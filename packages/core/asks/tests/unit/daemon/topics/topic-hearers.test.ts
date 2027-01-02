/**
 * WHO HEARS THE NEWS OF A TOPIC: one ferret, asked of the one rule. The ferret that made the topic when it is a person's own; else the first
 * interactive one above it; else its nearest lead still there; else nobody, and the topic stands as it is. Never the one that did it, never a
 * second ferret after a quiet while. On a real `asks.sqlite`, made-up names.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import type { AskId } from '../../../../contract/v2/index.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

const HOUR = 3_600_000;
const START = Date.parse('2026-12-29T09:00:00.000Z');
interface Facts {
  readonly ended: boolean;
  readonly stoppedAt?: string;
  readonly project?: string;
  readonly parent?: string;
  readonly mode?: 'auto' | 'interactive';
}
interface Told {
  readonly ferret: string;
  readonly text: string;
  readonly sendId: string;
}

const living = (more: Partial<Facts> = {}): Facts => ({ ended: false, project: 'garden', ...more });
const person = (more: Partial<Facts> = {}): Facts => living({ mode: 'interactive', ...more });
/** Two people's own ferrets (ada, bo), two helpers of ada (cy, di), a chain of automatic ferrets with nobody's own above it (eve, fay, gus), one alone (hal). */
const fresh = (): Record<string, Facts> => ({
  ada: person(),
  bo: person(),
  cy: living({ parent: 'ada' }),
  di: living({ parent: 'ada' }),
  gus: living(),
  fay: living({ parent: 'gus' }),
  eve: living({ parent: 'fay' }),
  hal: living(),
});

let rig: AsksRig;
let topics: TopicsService;
let now = START;
let facts: Record<string, Facts> = fresh();
let told: Told[] = [];
/** A ferret whose facts cannot be read right now. */
let unreadable: string | undefined;
const clock = {
  now: () => {
    now += 1000;
    return new Date(now).toISOString();
  },
};

beforeAll(async () => {
  rig = await asksRig();
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock,
    publish: { changed: () => undefined },
    activity: ((key: string) => (key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] })) as never,
    isHelper: async ferret => facts[ferret]?.parent !== undefined,
    isLeadOf: async (lead, ferret) => {
      for (let at = facts[ferret]?.parent; at !== undefined; at = facts[at]?.parent) if (at === lead) return true;
      return false;
    },
    nameOf: async ferret => `Name-${ferret}`,
    ferretFacts: async ferret => {
      if (ferret === unreadable) throw new Error('that ferret cannot be read');
      return facts[ferret];
    },
    projectOf: async ferret => facts[ferret]?.project,
    tell: async (ferret, text, sendId) => void told.push({ ferret, text, sendId }),
  });
});
beforeEach(() => {
  now = START;
  facts = fresh();
  told = [];
  unreadable = undefined;
});
afterAll(async () => await rig.dispose());

const sign = (): string => `n${crypto.randomUUID().replaceAll('-', '').slice(0, 10)}`;
const meta = (by: string) => ({ requestId: crypto.randomUUID(), by });
const topicOf = async (by: string): Promise<AskId> => {
  const own = `${sign()} ${sign()} ${sign()}`;
  return (await topics.createTopic('asks', { topic: { title: own, premise: `About ${own}`, tabs: [] } }, meta(by))).id;
};
const who = () => told.map(line => line.ferret);

describe('the news that a topic was closed', () => {
  test('a helper made it: its lead, the person above it, hears, and the helper hears nothing', async () => {
    const mine = await topicOf('cy');
    await topics.closeTopic('host', mine, 'done');
    expect(who()).toEqual(['ada']);
    expect(told[0]?.text).toContain(`The owner closed #T${mine.slice(1)}`);
    // The send id is the same one as before: a repeat of the act is the same message.
    expect(told[0]?.sendId).toStartWith(`topic-closed:${mine.slice(1)}:`);
  });

  test('a person’s own ferret made it: that ferret hears, and nobody above or below it', async () => {
    await topics.closeTopic('host', await topicOf('bo'), 'done');
    expect(who()).toEqual(['bo']);
  });

  test('automatic ferrets all the way up: the nearest lead hears, not the top one', async () => {
    await topics.closeTopic('host', await topicOf('eve'), 'done');
    expect(who()).toEqual(['fay']);
  });

  test('an automatic ferret with no lead: nobody is told, and the topic is closed all the same', async () => {
    const mine = await topicOf('hal');
    expect(await topics.closeTopic('host', mine, 'done')).toEqual({ closed: true });
    expect(told).toEqual([]);
    expect((await rig.store().ask(Number(mine.slice(1))))?.state).toBe('archived');
  });

  test('a lead that ended for good hears nothing: the next one above it does, and with none there, nobody', async () => {
    facts.ada = person({ ended: true });
    await topics.closeTopic('host', await topicOf('cy'), 'done');
    expect(told).toEqual([]);
    facts.bo = person();
    facts.di = living({ parent: 'bo' });
    await topics.closeTopic('host', await topicOf('di'), 'done');
    expect(who()).toEqual(['bo']);
  });

  test('the lead that closes its helper’s topic itself is not told of its own act, and the helper is not told either', async () => {
    await topics.closeTopic('ada', await topicOf('cy'), 'tidy');
    await topics.closeTopic('ada', await topicOf('ada'), 'tidy');
    expect(told).toEqual([]);
  });
});

describe('a rule that cannot be read', () => {
  test('never undoes what was done: the topic is closed all the same, and nobody is told', async () => {
    const mine = await topicOf('cy');
    unreadable = 'ada';
    expect(await topics.closeTopic('host', mine, 'done')).toEqual({ closed: true });
    expect(told).toEqual([]);
  });
});

describe('the news that a closed topic is open again, or joined, or on its own again', () => {
  test('the owner opens a topic of a helper again: one line, to the person above it', async () => {
    const mine = await topicOf('di');
    await topics.closeTopic('host', mine, 'by mistake');
    told = [];
    await topics.openTopic('host', mine);
    expect(who()).toEqual(['ada']);
    expect(told[0]?.text).toContain(`The owner opened #T${mine.slice(1)} again`);
    expect(told[0]?.sendId).toStartWith(`topic-opened:${mine.slice(1)}:`);
  });

  test('two helpers of one lead have their topics joined into its own: the lead hears one line for each, and the helpers none', async () => {
    const [into, one, two] = [await topicOf('ada'), await topicOf('cy'), await topicOf('di')];
    await topics.joinTopics('host', into, { from: [one, two] });
    expect(who()).toEqual(['ada', 'ada']);
    expect(told.map(line => line.sendId)).toEqual([
      expect.stringContaining(`topic-joined:${one.slice(1)}:`),
      expect.stringContaining(`topic-joined:${two.slice(1)}:`),
    ]);
    expect(told.every(line => line.text.endsWith('Write there from now on.'))).toBe(true);
    told = [];
    await topics.unjoinTopic('host', one);
    expect(who()).toEqual(['ada']);
    expect(told[0]?.text).toContain('is on its own again');
  });

  test('the topic of a person’s own ferret is joined: that ferret hears it once, and a helper’s topic joined with it reaches the same lead by its own line', async () => {
    const [into, mine] = [await topicOf('ada'), await topicOf('bo')];
    await topics.joinTopics('host', into, { from: [mine] });
    expect(who()).toEqual(['bo']);
  });

  test('the lead that joins its helper’s topic itself hears nothing of its own act', async () => {
    const [into, one] = [await topicOf('ada'), await topicOf('cy')];
    await topics.joinTopics('ada', into, { from: [one], why: 'one subject' });
    expect(told).toEqual([]);
  });
});

describe('a lead that was stopped', () => {
  test('stopped above a stopped helper: the lead, the person, reads the one line, and the helper none', async () => {
    const stoppedAt = new Date(START - 73 * HOUR).toISOString();
    facts.ada = person({ stoppedAt });
    facts.cy = living({ parent: 'ada', stoppedAt });
    facts.nora = person();
    await topics.closeTopic('nora', await topicOf('cy'), 'nobody leads it');
    expect(told).toEqual([
      {
        ferret: 'ada',
        text: 'While you were stopped, another lead of your project closed or joined topics or items of yours. See which: fy topic ls',
        sendId: `tidied:ada:${stoppedAt}`,
      },
    ]);
  });
});
