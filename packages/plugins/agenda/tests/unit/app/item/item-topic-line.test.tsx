/** THE TOPIC AN ITEM NAMES, said on its page: its name, and what became of it when it is no longer open. Every name is invented. */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted } from '@ferretry/app/testing';
import { ItemTopicLine } from '../../../../app/features/agenda/item/item-topic-line.tsx';
import { mountShell, spin } from '../../../support/app/agenda-mount.tsx';
import { topicRead, topicWorld } from '../../../support/app/topic-world.ts';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const line = (over: Record<string, unknown>) => ({
  id: 1,
  ask: 'A1',
  title: 'Garden plans',
  kind: 'closed',
  what: 'topic',
  byName: 'Zeus',
  at: '2026-12-29T09:00:00.000Z',
  until: '2027-01-29T09:00:00.000Z',
  live: true,
  ...over,
});

/** The machine: every topic read is the world's one topic; the tidy line is what the test says (`undefined`: none), and every route asked is kept. */
const draw = async (view: ReturnType<typeof topicRead> | undefined, tidy?: unknown) => {
  const world = topicWorld();
  world.topic = topicRead({ topic: { ...topicRead().topic, title: 'Orchard plans' } });
  const asked: string[] = [];
  const client = world.runtime.client as unknown as { call: (route: string, init?: unknown) => Promise<unknown> };
  const call = client.call;
  client.call = async (route: string, init?: unknown) => {
    asked.push(route);
    return route === 'GET /v1/tidy' ? { lines: tidy === undefined ? [] : [tidy] } : call(route, init);
  };
  mounted = await mountShell(<ItemTopicLine id="A1" runtime={world.runtime} view={view} />);
  await spin();
  await interact(() => undefined);
  return { text: (mounted.container.querySelector('[data-item-topic]')?.textContent ?? null) as string | null, asked };
};

describe('the topic line on an item page', () => {
  it('names an open topic and asks nobody about a tidy-up', async () => {
    const { text, asked } = await draw(topicRead({ topic: { ...topicRead().topic, title: 'Orchard plans' } }));
    expect(text).toBe('Topic: Orchard plans #T1.');
    expect(asked).toEqual([]);
  });

  it('is a press to that topic: beside its ferret, or its own page where it has none', async () => {
    const daemon = topicWorld().runtime.connection.daemonId;
    for (const [lead, href] of [
      ['ferret-1', `/d/${daemon}/ferrets/ferret-1/chat?topic=A1`],
      [undefined, `/d/${daemon}/topic/A1`],
    ] as const) {
      await draw(topicRead({ lead }));
      expect(mounted?.container.querySelector('[data-item-topic] a')?.getAttribute('href')).toBe(href);
      await mounted?.unmount();
    }
  });

  it('says a topic that ended with no line of a ferret is closed', async () => {
    const { text } = await draw(topicRead({ state: 'archived' }));
    expect(text).toContain('It is closed.');
  });

  it('says who closed it, why, and until when the owner can take it back', async () => {
    const { text } = await draw(topicRead({ state: 'archived' }), line({ why: 'all done' }));
    expect(text).toContain('Zeus closed it: all done. Undo until Jan 29.');
  });

  it('says a topic a ferret deleted was deleted', async () => {
    const { text } = await draw(topicRead({ state: 'archived' }), line({ kind: 'deleted' }));
    expect(text).toContain('Zeus deleted it. Undo until Jan 29.');
  });

  it('says a topic joined into another leads there, with the title of the end of the chain', async () => {
    const { text } = await draw(
      topicRead({ state: 'archived', joinedInto: 'A4' as never }),
      line({ kind: 'joined', into: 'A3', why: 'the same work' }),
    );
    expect(text).toContain('It was joined into Orchard plans #T4 — Zeus joined it: the same work. Undo until Jan 29.');
  });

  it('draws nothing while the topic has not been read', async () => {
    expect((await draw(undefined)).text).toBeNull();
  });
});
