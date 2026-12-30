/** WHAT HAPPENED TO A TOPIC, ON ITS OWN PAGE: the line of a close, a delete or a join by a ferret, its link to the end of the chain, and the press that takes it back. */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount } from '@ferretry/app/testing';
import { TopicTidyLine } from '../../../app/features/topic-tidy-line.tsx';
import { topicRead } from '../../support/app/topic-world.ts';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const line = (over: Record<string, unknown>) => ({
  id: 9,
  ask: 'A9',
  title: 'Garden plans',
  kind: 'closed',
  what: 'topic',
  byName: 'Zeus',
  at: '2026-12-29T09:00:00.000Z',
  until: '2027-01-29T09:00:00.000Z',
  live: true,
  ...over,
});

const machine = (tidy: unknown, target: 'there' | 'broken' = 'there') => {
  const posts: string[] = [];
  const client = {
    call: async (route: string, init?: { readonly params?: Record<string, string> }) => {
      if (route === 'GET /v1/tidy') return { lines: tidy === undefined ? [] : [tidy] };
      if (route === 'GET /v1/topics/:id') {
        if (target === 'broken') throw Object.assign(new Error('busy'), { status: 503 });
        return topicRead({ id: 'A4' as never, topic: { ...topicRead().topic, title: 'Orchard plans' } });
      }
      if (route === 'POST /v1/topics/:id/open') {
        posts.push(`open ${init?.params?.id}`);
        return { opened: true };
      }
      throw new Error(`not asked for here: ${route}`);
    },
    subscribe: () => () => undefined,
  };
  return { client, posts };
};

const draw = async (
  client: ReturnType<typeof machine>['client'],
  topic: ReturnType<typeof topicRead>,
  opened: string[] = [],
  changed: () => void = () => undefined,
) => {
  mounted = await mount(
    <TopicTidyLine
      id="A9"
      onChanged={changed}
      onOpenTopic={next => opened.push(next)}
      runtime={{ client, daemon: 'd' } as never}
      topic={topic}
    />,
  );
  await interact(() => undefined);
  return mounted.container as HTMLElement;
};

describe('the line on a topic a ferret tidied away', () => {
  it('a joined topic says into which one, by whom, why and until when, links to the end of the chain, and Undo takes it back', async () => {
    const { client, posts } = machine(line({ kind: 'joined', into: 'A3', why: 'the same work.' }));
    const opened: string[] = [];
    let changed = 0;
    const root = await draw(
      client,
      topicRead({ state: 'archived', joinedInto: 'A4' as never }),
      opened,
      () => (changed += 1),
    );
    const words = root.querySelector('[data-topic-tidy-line]')?.textContent ?? '';
    expect(words).toContain('Joined into Orchard plans #T4');
    expect(words).toContain('by Zeus: the same work. Undo until Jan 29.');
    const link = root.querySelector<HTMLButtonElement>('.fy-topic__tidyLink');
    await interact(() => link?.click());
    expect(opened).toEqual(['A4']);
    const undo = [...root.querySelectorAll<HTMLButtonElement>('button')].find(each => each.textContent === 'Undo');
    await interact(() => undo?.click());
    await interact(() => undefined);
    expect(posts).toEqual(['open A9']);
    expect(changed).toBe(1);
  });

  it('the title of the end of the chain that cannot be read leaves the number alone, and a join whose line is gone still leads there', async () => {
    const { client } = machine(undefined, 'broken');
    const root = await draw(client, topicRead({ state: 'archived', joinedInto: 'A4' as never }));
    const words = root.querySelector('[data-topic-tidy-line]')?.textContent ?? '';
    expect(words).toContain('Joined into #T4.');
    expect([...root.querySelectorAll('button')].some(each => each.textContent === 'Undo')).toBe(false);
  });

  it('a closed topic and a deleted one say who and why, with the press that takes it back', async () => {
    for (const [kind, press] of [
      ['closed', 'Open again'],
      ['deleted', 'Bring back'],
    ] as const) {
      const { client } = machine(line({ kind, why: 'a wrong start' }));
      const root = await draw(client, topicRead({ state: 'archived' }));
      expect(root.querySelector('[data-topic-tidy-line]')?.textContent).toContain(
        `Zeus ${kind === 'closed' ? 'closed' : 'deleted'} it: a wrong start. Undo until Jan 29.`,
      );
      expect([...root.querySelectorAll('button')].some(each => each.textContent === press)).toBe(true);
      await mounted?.unmount();
      mounted = null;
    }
  });

  it('an open topic, or an archived one nobody tidied, has no line', async () => {
    const { client } = machine(undefined);
    expect((await draw(client, topicRead({ state: 'open' }))).querySelector('[data-topic-tidy-line]')).toBeNull();
    await mounted?.unmount();
    const root = await draw(client, topicRead({ state: 'archived' }));
    expect(root.querySelector('[data-topic-tidy-line]')).toBeNull();
  });
});
