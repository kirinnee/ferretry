/** HOW A TOPIC RUNS, PRESSED ON ITS PAGE: the word that stands, the press that changes it and nothing else of the topic, on this device and on the other. */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted } from '@ferretry/app/testing';
import type { ScreenProps } from '@ferretry/kernel/manifest';
import { createTopicScreen } from '../../../app/views/topic-screen.tsx';
import type { TopicReadView } from '../../../contract/index.ts';
import { click, goTo, mountShell, spin, TOPIC_SCREENS } from '../../support/app/topic-mount.tsx';
import { topicRead, topicWorld, type TopicWorld } from '../../support/app/topic-world.ts';

ensureDom();

let drawn: Mounted[] = [];
beforeEach(() => goTo('/d/x/topic/A1?tab=now'));
afterEach(async () => {
  for (const each of drawn) await each.unmount();
  drawn = [];
});

const opened = (over: Partial<TopicReadView> = {}): TopicReadView => topicRead({ lead: 'willow', ...over });

/** The scripted machine, which also takes the whole write as the daemon does: one etag, one version more. */
const machine = (topic: TopicReadView) => {
  const world = topicWorld();
  world.topic = topic;
  const puts: { readonly etag: string; readonly topic: TopicReadView['topic'] }[] = [];
  const hooks = { before: (): void => undefined, refuse: undefined as { status: number; message: string } | undefined };
  const headers: Record<string, string>[] = [];
  const read = world.client.call.bind(world.client);
  (world.client as { call: unknown }).call = async (route: string, init?: { body?: unknown; headers?: unknown }) => {
    if (route !== 'PUT /v1/topics/:id') return await read(route as never, init as never);
    const body = init?.body as (typeof puts)[number];
    headers.push(init?.headers as Record<string, string>);
    if (hooks.refuse !== undefined) throw Object.assign(new Error(hooks.refuse.message), hooks.refuse);
    hooks.before();
    const now = world.topic as TopicReadView;
    if (body.etag !== now.etag) throw Object.assign(new Error('changed since you read it'), { status: 409 });
    puts.push(body);
    world.topic = { ...now, etag: `${now.etag}+`, topic: body.topic };
    return { etag: `${now.etag}+`, changed: true };
  };
  return { world, puts, hooks, headers };
};

const draw = async (world: TopicWorld): Promise<HTMLElement> => {
  const Screen = createTopicScreen(world.client);
  const mounted = await mountShell(
    <Screen {...({ params: { topic: 'A1' } } as unknown as ScreenProps)} />,
    TOPIC_SCREENS as never,
  );
  drawn.push(mounted);
  await spin();
  return mounted.container as HTMLElement;
};
const wordOn = (root: ParentNode): string | undefined =>
  root.querySelector<HTMLElement>('[data-topic-word]')?.dataset.topicWord;
const pressedOn = (root: ParentNode): (string | null)[] =>
  [...root.querySelectorAll('[data-topic-word] [aria-pressed="true"]')].map(each => each.textContent);

describe('how a topic runs, on its page', () => {
  it('has neither press in until the owner said one, and one press lets it go on: here at once, and on the other device', async () => {
    const { world, puts, headers } = machine(opened());
    const here = await draw(world);
    const there = await draw(world);
    expect([wordOn(here), pressedOn(here)]).toEqual(['none', []]);
    // The one word is the lead's right to merge as well: whoever presses reads that, on either side.
    expect(here.querySelector('[data-topic-word]')?.textContent).toContain(
      'its ferrets decide who says yes to a plan, and the lead asks before it merges. Sign-in, money, deleting and going live always come to you.',
    );

    await click(here, { text: 'Keep going' });
    expect(puts).toEqual([{ etag: 'e1', topic: { ...opened().topic, autonomy: 'own' } }]);
    expect(headers[0]?.['x-fy-topic-owner-write']).toBe('1');
    expect([wordOn(here), pressedOn(here)]).toEqual(['own', ['Keep going']]);
    expect(here.querySelector('[data-topic-word]')?.textContent).toContain('the lead also decides when to merge');
    await interact(() => world.changed());
    await spin();
    expect([wordOn(there), pressedOn(there)]).toEqual(['own', ['Keep going']]);

    await click(there, { text: 'Ask me first' });
    await interact(() => world.changed());
    await spin();
    expect([wordOn(here), wordOn(there)]).toEqual(['ask', 'ask']);
  });

  it('keeps what a ferret wrote on the topic between the read and the press', async () => {
    const { world, puts, hooks } = machine(opened());
    const root = await draw(world);
    hooks.before = () => {
      hooks.before = () => undefined;
      world.topic = opened({ etag: 'e2', topic: { ...opened().topic, context: 'Rewritten.' } });
    };
    await click(root, { text: 'Keep going' });
    expect(puts).toEqual([{ etag: 'e2', topic: { ...opened().topic, context: 'Rewritten.', autonomy: 'own' } }]);
    expect(wordOn(root)).toBe('own');
  });

  it('says why when it is not taken, and the word that stood still stands', async () => {
    const { world, puts, hooks } = machine(opened({ topic: { ...opened().topic, autonomy: 'own' } }));
    const root = await draw(world);
    expect(wordOn(root)).toBe('own');
    hooks.refuse = { status: 403, message: 'This device may not answer.' };
    await click(root, { text: 'Ask me first' });
    expect(root.querySelector('[data-topic-word] [role="alert"]')?.textContent).toContain('may not answer');
    hooks.refuse = undefined;
    hooks.before = () => {
      world.topic = opened({ etag: `${(world.topic as TopicReadView).etag}x` });
    };
    await click(root, { text: 'Ask me first' });
    expect(root.querySelector('[data-topic-word] [role="alert"]')?.textContent).toContain('changed since');
    expect([puts, wordOn(root)]).toEqual([[], 'own']);
  });

  it('has no press where it would say nothing true: a topic no ferret opened, a closed one, one joined into another', async () => {
    for (const topic of [topicRead(), opened({ state: 'archived' }), opened({ joinedInto: 'A4' as never })]) {
      const root = await draw(machine(topic).world);
      expect(root.querySelector('[data-topic="A1"]')).not.toBeNull();
      expect(wordOn(root)).toBeUndefined();
    }
  });
});
