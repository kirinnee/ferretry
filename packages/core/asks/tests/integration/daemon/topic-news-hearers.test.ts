import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { AskId } from '../../../contract/v2/index.ts';
import type { AgendaContextSession, AgendaFerretsContext } from '../../../contract/index.ts';
import { agendaContext } from '../../../daemon/adapters/agenda-context.ts';
import { TopicsService } from '../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../support/daemon/asks-db-rig.ts';

/**
 * WHO HEARS THE NEWS OF A TOPIC, through the program's own reading of the ferrets (`agendaContext().facts`, so the mode and the lead come from a
 * ferret's summary as the daemon reads them) and a real `asks.sqlite`: two people's own ferrets (ada, bo) and two automatic helpers of one of them
 * (cy, di). One topic of a helper goes through every act that is news — closed, opened again, joined into another, taken back — and the messages are
 * COUNTED per ferret: each act reaches the person above the helper once, and nobody else.
 */
const sessions: Record<string, Partial<AgendaContextSession> & { readonly id: string }> = {
  ada: { id: 'ada', mode: 'interactive' },
  bo: { id: 'bo', mode: 'interactive' },
  cy: { id: 'cy', mode: 'auto', parent: 'ada', background: true },
  di: { id: 'di', mode: 'auto', parent: 'ada', background: true },
};
const ferrets: AgendaFerretsContext = {
  has: async id => id in sessions,
  leadOf: async id => sessions[id]?.parent,
  addressOf: async id => id,
  get: async id => {
    const found = sessions[id];
    return found === undefined ? undefined : ({ mode: 'auto', updatedAt: '1', ...found } as AgendaContextSession);
  },
  all: async () => Object.keys(sessions),
};
const { facts } = agendaContext(key => (key === 'ferrets' ? ferrets : 'unavailable') as never);

let rig: AsksRig;
let topics: TopicsService;
let told: { readonly ferret: string; readonly text: string; readonly sendId: string }[] = [];
const count = (ferret: string): number => told.filter(line => line.ferret === ferret).length;
const counts = () => Object.fromEntries(Object.keys(sessions).map(ferret => [ferret, count(ferret)]));

beforeAll(async () => {
  rig = await asksRig();
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: () => new Date().toISOString() },
    publish: { changed: () => undefined },
    activity: (() => 'unavailable') as never,
    isHelper: async ferret => sessions[ferret]?.parent !== undefined,
    isLeadOf: async (lead, ferret) => sessions[ferret]?.parent === lead,
    nameOf: async ferret => `Name-${ferret}`,
    ferretFacts: facts as never,
    tell: async (ferret, text, sendId) => void told.push({ ferret, text, sendId }),
  });
});
afterAll(async () => await rig.dispose());

const sign = (): string => `n${crypto.randomUUID().replaceAll('-', '').slice(0, 10)}`;
const topicOf = async (by: string): Promise<AskId> => {
  const own = `${sign()} ${sign()} ${sign()}`;
  const topic = { title: own, premise: `About ${own}`, tabs: [] };
  return (await topics.createTopic('asks', { topic }, { requestId: crypto.randomUUID(), by })).id;
};

describe('the news of a topic a helper made, read through the daemon’s own facts', () => {
  test('each act is told once, to the person above the helper, and the count per ferret says so', async () => {
    const [mine, into] = [await topicOf('cy'), await topicOf('bo')];
    told = [];
    await topics.closeTopic('host', mine, 'done');
    expect(counts()).toEqual({ ada: 1, bo: 0, cy: 0, di: 0 });
    await topics.openTopic('host', mine);
    expect(counts()).toEqual({ ada: 2, bo: 0, cy: 0, di: 0 });
    await topics.joinTopics('host', into, { from: [mine] });
    expect(counts()).toEqual({ ada: 3, bo: 0, cy: 0, di: 0 });
    await topics.unjoinTopic('host', mine);
    expect(counts()).toEqual({ ada: 4, bo: 0, cy: 0, di: 0 });
    expect(told.map(line => line.sendId.split(':')[0])).toEqual([
      'topic-closed',
      'topic-opened',
      'topic-joined',
      'topic-unjoined',
    ]);
  });

  test('the person’s own topic goes to that person; a topic of the other helper goes to the same lead, not to the first helper', async () => {
    told = [];
    await topics.closeTopic('host', await topicOf('bo'), 'done');
    await topics.closeTopic('host', await topicOf('di'), 'done');
    await topics.closeTopic('host', await topicOf('ada'), 'done');
    expect(told.map(line => line.ferret)).toEqual(['bo', 'ada', 'ada']);
    expect(counts()).toEqual({ ada: 2, bo: 1, cy: 0, di: 0 });
  });
});
