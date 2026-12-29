/**
 * THE WORDS OF A TOPIC: the page says WHAT it shows, once (the topic, with a stamp that moves when the topic was rewritten), and nothing is
 * asked where no plugin gives words. No page here names the plugin that keeps them.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { PROSE_WORDS_HOOK } from '@ferretry/app';
import { ensureDom, type Mounted, WithAppHooks, WithViewPlace } from '@ferretry/app/testing';
import { TopicPage } from '../../../app/features/topic-page.tsx';
import { mountShell } from '../../support/app/topic-mount.tsx';
import { topicRead, topicWorld } from '../../support/app/topic-world.ts';

ensureDom();

/** The same list every time, as the plugin gives it while nothing changed (a new one each time would never settle). */
const NO_WORDS: readonly unknown[] = [];

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const draw = async (provided: Record<string, unknown>) => {
  const world = topicWorld();
  world.topic = topicRead({ goal: 'Beans all summer.' });
  mounted = await mountShell(
    <WithAppHooks provided={provided}>
      <WithViewPlace place={{ daemon: 'd1' } as never}>
        <TopicPage
          now={Date.parse('2026-12-18T12:00:00.000Z')}
          onBack={() => undefined}
          runtime={world.runtime}
          topic="A1"
        />
      </WithViewPlace>
    </WithAppHooks>,
  );
  return mounted.container as HTMLElement;
};

describe('the words of a topic on its page', () => {
  it('asks once for the topic it shows, with a stamp', async () => {
    const asked: unknown[] = [];
    const root = await draw({
      [PROSE_WORDS_HOOK]: {
        read: () => NO_WORDS,
        watch: (shown: unknown) => {
          asked.push(shown);
          return () => undefined;
        },
      },
    });
    expect(root.querySelector('[data-topic-goal]')).not.toBeNull();
    expect(asked.length).toBe(1);
    const shown = asked[0] as { topic?: string; stamp?: string };
    expect(shown.topic).toBe('A1');
    expect(typeof shown.stamp).toBe('string');
  });

  it('asks nothing where no plugin gives words, and draws the page as it was', async () => {
    const root = await draw({});
    expect(root.querySelector('[data-topic-goal]')).not.toBeNull();
  });
});
