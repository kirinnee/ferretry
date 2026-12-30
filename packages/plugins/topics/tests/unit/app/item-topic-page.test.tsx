/** One page of a topic inside an item: drawn as the topic draws it, and "Open topic" on its first line leads to the whole topic beside its ferret's chat. */
import { afterEach, describe, expect, it } from 'bun:test';
import { FerretWorkspace } from '@ferretry/app';
import { ensureDom, type Mounted } from '@ferretry/app/testing';
import { OverlayOwnChatProvider } from '@ferretry/app/testing/router';
import type { PanelProps } from '@ferretry/kernel/manifest';
import type { FunctionComponent } from 'react';
import { createItemTopicPage } from '../../../app/views/item-topic-page.tsx';
import { click, goTo, here, mountShell } from '../../support/app/topic-mount.tsx';
import { TopicShell } from '../../support/app/topic-shell.tsx';
import { DAEMON, topicWorld } from '../../support/app/topic-world.ts';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const PAGE = { id: 'status', title: 'Status', type: 'status', body: 'Building.' };
const props = (over: Record<string, unknown> = {}) =>
  ({ subject: 'A12', tab: PAGE, tabs: [PAGE], docKey: 'item:A3', lead: 'zoe', ...over }) as unknown as PanelProps;

describe('a topic’s page in an item', () => {
  it('has "Open topic" before its words, to its ferret’s chat with the topic open on this same page, one step on, so Back is the item', async () => {
    const Page = createItemTopicPage(topicWorld().client) as FunctionComponent<PanelProps>;
    goTo(`/d/${DAEMON}/agenda/zoe/A3`);
    mounted = await mountShell(<Page {...props()} />);
    expect(mounted.container.textContent).toBe(' Open topicBuilding.');
    expect(mounted.container.querySelector('[data-open-topic] [data-topic-mark]')).not.toBeNull();
    const steps = window.history.length;
    await click(mounted.container, '[data-open-topic]');
    expect(here()).toBe(`/d/${DAEMON}/ferrets/zoe/chat?topic=A12&page=status`);
    expect(window.history.length).toBe(steps + 1);
  });

  it('with no ferret goes to the topic’s own page, and with a slot that names no topic has no way at all', async () => {
    const Page = createItemTopicPage(topicWorld().client) as FunctionComponent<PanelProps>;
    mounted = await mountShell(<Page {...props({ lead: undefined })} />);
    await click(mounted.container, '[data-open-topic]');
    expect(here()).toBe(`/d/${DAEMON}/topic/A12?tab=page:status`);
    await mounted.unmount();
    mounted = await mountShell(<Page {...props({ subject: undefined })} />);
    expect(mounted.container.querySelector('[data-open-topic]')).toBeNull();
    expect(mounted.container.textContent).toContain('Building.');
  });

  it('beside the chat already, it opens there and the address stays', async () => {
    const { client } = topicWorld();
    const Page = createItemTopicPage(client) as FunctionComponent<PanelProps>;
    const asked: string[] = [];
    const Topics = ({ intent }: Record<string, unknown>) => {
      const got = intent as PanelProps['intent'];
      if (got?.action === 'show-topic') asked.push(got.target ?? '');
      return null;
    };
    goTo(`/d/${DAEMON}/ferrets/zoe/chat`);
    mounted = await mountShell(
      <TopicShell panels={{ 'ferret.side': [{ plugin: 'topics', id: 'topic', view: Topics }] }}>
        <FerretWorkspace chat={<Page {...props()} />} daemon={DAEMON} subject="zoe" />
      </TopicShell>,
    );
    await click(mounted.container, '[data-open-topic]');
    expect(new Set(asked)).toEqual(new Set(['A12/status']));
    expect(here()).toBe(`/d/${DAEMON}/ferrets/zoe/chat`);
  });

  describe('over its own ferret’s chat, as a sheet (an item)', () => {
    const asking = () => {
      const asked: string[] = [];
      const Topics = ({ intent }: Record<string, unknown>) => {
        const got = intent as PanelProps['intent'];
        if (got?.action === 'show-topic') asked.push(got.target ?? '');
        return null;
      };
      return { asked, Topics };
    };
    const withWidth = async (width: number, run: () => Promise<void>): Promise<void> => {
      const before = window.innerWidth;
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
      try {
        await run();
      } finally {
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: before });
      }
    };

    it('opens the topic as a tab beside the item on a window with room for the side column: the item and its address stay', async () => {
      const { client } = topicWorld();
      const Page = createItemTopicPage(client) as FunctionComponent<PanelProps>;
      const { asked, Topics } = asking();
      const item = `/d/${DAEMON}/agenda/zoe/A3`;
      goTo(item);
      const steps = window.history.length;
      await withWidth(1280, async () => {
        mounted = await mountShell(
          <TopicShell panels={{ 'ferret.side': [{ plugin: 'topics', id: 'topic', view: Topics }] }}>
            <FerretWorkspace
              chat={
                <OverlayOwnChatProvider value={`${DAEMON}/zoe`}>
                  <Page {...props()} />
                </OverlayOwnChatProvider>
              }
              daemon={DAEMON}
              subject="zoe"
            />
          </TopicShell>,
        );
        await click(mounted.container, '[data-open-topic]');
      });
      expect(new Set(asked)).toEqual(new Set(['A12/status']));
      expect(here()).toBe(item);
      expect(window.history.length).toBe(steps);
    });

    it('goes to the chat with the topic open, one step on, on a phone (one place there), and so Back is the item', async () => {
      const Page = createItemTopicPage(topicWorld().client) as FunctionComponent<PanelProps>;
      goTo(`/d/${DAEMON}/agenda/zoe/A3`);
      const steps = window.history.length;
      await withWidth(390, async () => {
        mounted = await mountShell(
          <OverlayOwnChatProvider value={`${DAEMON}/zoe`}>
            <Page {...props()} />
          </OverlayOwnChatProvider>,
        );
        await click(mounted.container, '[data-open-topic]');
      });
      expect(here()).toBe(`/d/${DAEMON}/ferrets/zoe/chat?topic=A12&page=status`);
      expect(window.history.length).toBe(steps + 1);
    });

    it('goes to the topic’s ferret’s chat, not beside the item, when the item stands over another ferret’s chat', async () => {
      const Page = createItemTopicPage(topicWorld().client) as FunctionComponent<PanelProps>;
      goTo(`/d/${DAEMON}/agenda/zoe/A3`);
      await withWidth(1280, async () => {
        mounted = await mountShell(
          <OverlayOwnChatProvider value={`${DAEMON}/other`}>
            <Page {...props()} />
          </OverlayOwnChatProvider>,
        );
        await click(mounted.container, '[data-open-topic]');
      });
      expect(here()).toBe(`/d/${DAEMON}/ferrets/zoe/chat?topic=A12&page=status`);
    });
  });
});
