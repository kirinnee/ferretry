/**
 * THE TABS OF A TOPIC WHILE A PLUGIN IS OFF: a tab is left out only where the machine SAYS every plugin that draws it is switched off, and an
 * old link to a tab that is not there opens Now. Decisions is the Agenda's, Tasks Board's, Watches Loops', and the Log is the Agenda's with
 * Loops' checks under it. The machine's word is a shell stand-in (`support/app/topic-shell.tsx`); the daemon is scripted.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, type Mounted } from '@ferretry/app/testing';
import { TopicPage } from '../../../app/features/topic-page.tsx';
import { mountShell } from '../../support/app/topic-mount.tsx';
import { HOLDS_ALL, TopicShell } from '../../support/app/topic-shell.tsx';
import { summary, topicRead, topicWorld } from '../../support/app/topic-world.ts';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const ALL = ['now', 'tasks', 'decisions', 'watches', 'log'];

const draw = async (off: readonly string[], tab: string | null = null): Promise<HTMLElement> => {
  const world = topicWorld();
  // a topic with no pages of its own that holds something for every tab: the five tabs and nothing else
  world.topic = topicRead({
    topic: { ...topicRead().topic, tabs: [] },
    agendas: [summary(2), summary(3, { state: 'answered' })],
  });
  mounted = await mountShell(
    <TopicShell off={off} panels={HOLDS_ALL}>
      <TopicPage onBack={() => undefined} runtime={world.runtime} tab={tab} topic="A1" />
    </TopicShell>,
  );
  return mounted.container as HTMLElement;
};

const shown = (root: ParentNode): (string | null)[] =>
  [...root.querySelectorAll('[role="tab"][data-tab]')].map(each => each.getAttribute('data-tab'));
const open = (root: ParentNode): string | null | undefined =>
  root.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute('data-tab');

describe('with everything on', () => {
  it('has the five tabs, and each link opens its own tab', async () => {
    for (const tab of ALL) {
      const root = await draw([], tab);
      expect(shown(root)).toEqual(ALL);
      expect(open(root)).toBe(tab);
      await mounted?.unmount();
    }
    mounted = null;
  });
});

describe('with one plugin off', () => {
  for (const [plugin, tab, word] of [
    ['agenda', 'decisions', 'Decisions'],
    ['board', 'tasks', 'Tasks'],
    ['loops', 'watches', 'Watches'],
  ] as const)
    it(`has no ${word} tab with ${plugin} off, and an old link to it opens Now`, async () => {
      const root = await draw([plugin], tab);
      expect(shown(root)).toEqual(ALL.filter(each => each !== tab));
      expect(open(root)).toBe('now');
      expect(root.querySelector('[role="tabpanel"] [data-now]')).not.toBeNull();
      expect(root.querySelector('[data-empty]')).toBeNull();
      expect(root.querySelector('[role="tablist"]')?.textContent).not.toContain(word);
    });

  it('keeps the Log with the Agenda off (the watches’ checks are left of it) and with Loops off (the items’ log is)', async () => {
    for (const plugin of ['agenda', 'loops']) {
      const root = await draw([plugin], 'log');
      expect(shown(root)).toContain('log');
      expect(open(root)).toBe('log');
      await mounted?.unmount();
    }
    mounted = null;
  });

  it('takes no tab away for a plugin the page does not draw', async () => {
    const root = await draw(['conversation']);
    expect(shown(root)).toEqual(ALL);
  });
});

describe('with several plugins off', () => {
  it('has no Log with the Agenda AND Loops off, and an old link to it opens Now', async () => {
    const root = await draw(['agenda', 'loops'], 'log');
    expect(shown(root)).toEqual(['now', 'tasks']);
    expect(open(root)).toBe('now');
  });

  it('has neither Tasks nor Watches with Board and Loops off, and the Log stays', async () => {
    const root = await draw(['board', 'loops'], 'log');
    expect(shown(root)).toEqual(['now', 'decisions', 'log']);
    expect(open(root)).toBe('log');
  });

  it('has only Now with all three off', async () => {
    const root = await draw(['agenda', 'board', 'loops'], 'decisions');
    expect(root.querySelector('[role="tablist"]')).toBeNull();
    expect(root.querySelector('[data-now]')).not.toBeNull();
  });
});
