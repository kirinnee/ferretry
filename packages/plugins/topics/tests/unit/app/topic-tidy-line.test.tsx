/** WHAT HAPPENED TO A TOPIC, ON ITS OWN PAGE: the line of a close, a delete or a join by a ferret, its link to the end of the chain, and the press that takes it back. */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount } from '@ferretry/app/testing';
import { ClosedFoot } from '../../../app/features/topic-closing.tsx';
import { TopicPage } from '../../../app/features/topic-page.tsx';
import { TopicTidyLine } from '../../../app/features/topic-tidy-line.tsx';
import { mountShell, spin } from '../../support/app/topic-mount.tsx';
import { topicRead, topicWorld } from '../../support/app/topic-world.ts';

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
  opened: string[] | null = [],
  changed: () => void = () => undefined,
) => {
  mounted = await mount(
    <TopicTidyLine
      id="A9"
      onChanged={changed}
      onOpenTopic={opened === null ? undefined : next => opened.push(next)}
      runtime={{ client, daemon: 'd' } as never}
      topic={topic}
    />,
  );
  await interact(() => undefined);
  return mounted.container as HTMLElement;
};

/** Takes the drawn page away (a function, so a later draw is not read as "still null"). */
const leave = async (): Promise<void> => {
  await mounted?.unmount();
  mounted = null;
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
      await leave();
    }
  });

  it('where no way to another topic is handed in, the end of the chain is words and no button', async () => {
    const { client } = machine(line({ kind: 'joined', into: 'A3' }));
    const root = await draw(client, topicRead({ state: 'archived', joinedInto: 'A4' as never }), null);
    expect(root.querySelector('[data-topic-tidy-line]')?.textContent).toContain('Joined into Orchard plans #T4');
    expect(root.querySelector('.fy-topic__tidyLink')).toBeNull();
  });

  it('a refused Undo shows the machine’s own sentence, and the other press with no sentence says to try again', async () => {
    const said = 'A11 was joined into later: take that back first';
    for (const [failure, shown] of [
      [new Error(said), said],
      ['busy', 'It could not be taken back. Try again.'],
    ] as const) {
      const { client } = machine(line({ kind: 'joined', into: 'A3' }));
      const call = client.call;
      client.call = async (route: string, init?: { readonly params?: Record<string, string> }) => {
        if (route === 'POST /v1/topics/:id/open') throw failure;
        return call(route, init);
      };
      const root = await draw(client, topicRead({ state: 'archived', joinedInto: 'A4' as never }));
      const undo = [...root.querySelectorAll<HTMLButtonElement>('button')].find(each => each.textContent === 'Undo');
      await interact(() => undo?.click());
      await interact(() => undefined);
      expect(root.querySelector('[role="alert"]')?.textContent).toBe(shown);
      await leave();
    }
  });

  it('an open topic asks nobody, and an archived one nobody tidied has no line', async () => {
    const { client } = machine(undefined);
    const asked: string[] = [];
    const call = client.call;
    client.call = async (route: string, init?: { readonly params?: Record<string, string> }) => {
      asked.push(route);
      return call(route, init);
    };
    await draw(client, topicRead({ state: 'open' }));
    expect(asked).toEqual([]);
    await leave();
    expect((await draw(client, topicRead({ state: 'open' }))).querySelector('[data-topic-tidy-line]')).toBeNull();
    await leave();
    const root = await draw(client, topicRead({ state: 'archived' }));
    expect(root.querySelector('[data-topic-tidy-line]')).toBeNull();
  });
});

describe('the foot of Topics', () => {
  it('a joined topic says into which one and by whom, a join with no target says another topic, and each press says what it does', async () => {
    const reopened: string[] = [];
    const client = {
      call: async (route: string, init?: { readonly query?: Record<string, string> }) => {
        if (route === 'GET /v1/tidy')
          return {
            lines: [
              line({ id: 1, ask: 'A1', kind: 'joined', into: 'A4', why: 'the same work' }),
              line({ id: 2, ask: 'A2', kind: 'joined' }),
              line({ id: 3, ask: 'A3', kind: 'closed', why: 'all done' }),
              line({ id: 5, ask: 'A5', kind: 'deleted', title: 'A wrong start' }),
            ],
          };
        if (route === 'GET /v1/topics' && init?.query?.state === 'archived')
          return {
            rows: ['A1', 'A2', 'A3'].map(id => ({ id, title: `Topic ${id}`, at: '2026-12-29T09:00:00.000Z' })),
            next: null,
          };
        throw new Error(`not asked for here: ${route}`);
      },
      subscribe: () => () => undefined,
    };
    mounted = await mount(
      <ClosedFoot
        now={Date.parse('2026-12-30T12:00:00.000Z')}
        onOpen={() => undefined}
        onReopen={id => reopened.push(id)}
        runtime={{ client, daemon: 'd' } as never}
        version={0}
      />,
    );
    await interact(() => undefined);
    const root = mounted.container as HTMLElement;
    await interact(() => root.querySelector<HTMLButtonElement>('[aria-expanded]')?.click());
    await interact(() => undefined);
    const words = [...root.querySelectorAll('[data-topic-tidy]')].map(each => each.textContent);
    expect(words).toEqual([
      'Zeus joined it into #T4: the same work. Undo until Jan 29.',
      'Zeus joined it into another topic. Undo until Jan 29.',
      'Zeus closed it: all done. Undo until Jan 29.',
      'Zeus deleted it. Undo until Jan 29.',
    ]);
    const presses = [...root.querySelectorAll('button:not([data-topic-row])')].map(each => each.textContent);
    expect(presses).toEqual(['Closed (4)', 'Undo', 'Undo', 'Open again', 'Bring back']);
    await interact(() => [...root.querySelectorAll('button')].find(each => each.textContent === 'Undo')?.click());
    expect(reopened).toEqual(['A1']);
  });
});

describe('a page that stands open while its topic is joined, and the topic it was joined into is joined again', () => {
  it('says its OWN join (who, why) beside the link to the end of the chain, at each moment, with one mount', async () => {
    const world = topicWorld();
    world.topic = topicRead({ id: 'A9' as never });
    const call = world.runtime.client.call as (
      route: string,
      init?: { query?: Record<string, string> },
    ) => Promise<unknown>;
    // What the daemon answers (the real answers are pinned in the asks unit `topic-tidy-chain`): T9's line is its own join all the way.
    let tidy: unknown;
    (world.runtime.client as { call: unknown }).call = async (
      route: string,
      init?: { query?: Record<string, string> },
    ) => (route === 'GET /v1/tidy' ? { lines: tidy === undefined ? [] : [tidy] } : call(route, init));
    mounted = await mountShell(
      <TopicPage now={Date.now()} onBack={() => undefined} runtime={world.runtime} topic="A9" />,
    );
    await spin();
    const root = mounted.container as HTMLElement;
    expect(root.querySelector('[data-topic-tidy-line]')).toBeNull();

    // T9 into T4, why one.
    tidy = line({ kind: 'joined', into: 'A4', why: 'WHY ONE', byName: 'Tal' });
    world.topic = topicRead({ id: 'A9' as never, state: 'archived', joinedInto: 'A4' as never });
    await interact(() => world.changed());
    await spin();
    expect(root.querySelector('[data-topic-tidy-line]')?.textContent).toContain('Joined into');
    expect(root.querySelector('[data-topic-tidy-line]')?.textContent).toContain('#T4');
    expect(root.querySelector('[data-topic-tidy-line]')?.textContent).toContain('by Tal: WHY ONE');

    // T4 into T2, why two: T9 now leads to T2, and its own line is still the first join.
    world.topic = topicRead({ id: 'A9' as never, state: 'archived', joinedInto: 'A2' as never });
    await interact(() => world.changed());
    await spin();
    const words = root.querySelector('[data-topic-tidy-line]')?.textContent ?? '';
    expect(words).toContain('#T2');
    expect(words).toContain('by Tal: WHY ONE');
    expect(words).not.toContain('WHY TWO');
  });
});

describe('what a screen reader says of a closed row', () => {
  it('the rows under Closed say Archived, never Open', async () => {
    const client = {
      call: async (route: string, init?: { readonly query?: Record<string, string> }) => {
        if (route === 'GET /v1/tidy') return { lines: [] };
        if (route === 'GET /v1/topics' && init?.query?.state === 'archived')
          return { rows: [{ id: 'A3', title: 'Topic A3', at: '2026-12-29T09:00:00.000Z' }], next: null };
        throw new Error(`not asked for here: ${route}`);
      },
      subscribe: () => () => undefined,
    };
    mounted = await mount(
      <ClosedFoot
        now={Date.parse('2026-12-30T12:00:00.000Z')}
        onOpen={() => undefined}
        onReopen={() => undefined}
        runtime={{ client, daemon: 'd' } as never}
        version={0}
      />,
    );
    await interact(() => undefined);
    const root = mounted.container as HTMLElement;
    await interact(() => root.querySelector<HTMLButtonElement>('[aria-expanded]')?.click());
    await interact(() => undefined);
    const said = root.querySelector('[data-topic-row="A3"]')?.textContent ?? '';
    expect(said).toContain('Where it stands: Archived.');
    expect(said).not.toContain('Where it stands: Open');
  });
});
