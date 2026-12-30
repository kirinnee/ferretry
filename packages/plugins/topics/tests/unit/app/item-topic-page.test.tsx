/** One page of a topic inside an item: drawn as the topic draws it, and "Open topic" on its first line leads to the whole topic beside its ferret's chat. */
import { afterEach, describe, expect, it } from 'bun:test';
import { FerretWorkspace } from '@ferretry/app';
import { ensureDom, type Mounted } from '@ferretry/app/testing';
import { OverlayOwnChatProvider, PageCoveredProvider } from '@ferretry/app/testing/router';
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
  setWidth(usual);
});

const usual = window.innerWidth;
const ITEM = `/d/${DAEMON}/agenda/zoe/A3`;
const PAGE = { id: 'status', title: 'Status', type: 'status', body: 'Building.' };
const props = (over: Record<string, unknown> = {}) =>
  ({ subject: 'A12', tab: PAGE, tabs: [PAGE], docKey: 'item:A3', lead: 'zoe', ...over }) as unknown as PanelProps;

/** Sets the window's width the way the page hears of it. */
const setWidth = (to: number): void =>
  (window as unknown as { happyDOM: { setViewport(v: { width: number }): void } }).happyDOM.setViewport({ width: to });
/** The addresses `run` went to, one step of the history each: the chat that is there acts on its address at once and may change it again. */
const wentTo = async (run: () => Promise<void>): Promise<string[]> => {
  const went: string[] = [];
  const push = window.history.pushState;
  window.history.pushState = function (this: History, state: unknown, title: string, to?: string | URL | null) {
    went.push(String(to));
    push.call(this, state, title, to);
  };
  try {
    await run();
  } finally {
    window.history.pushState = push;
  }
  return went;
};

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

  describe('over a chat, as a sheet (an item)', () => {
    /** The item over the chat of `chat`, pressed: what that chat's side column was asked to show, and where the page went. */
    const press = async ({ chat = 'zoe', width = 1280, stacked = false }) => {
      const Page = createItemTopicPage(topicWorld().client) as FunctionComponent<PanelProps>;
      const asked: string[] = [];
      const Topics = ({ intent }: Record<string, unknown>) => {
        const got = intent as PanelProps['intent'];
        if (got?.action === 'show-topic') asked.push(got.target ?? '');
        return null;
      };
      setWidth(width);
      goTo(ITEM);
      mounted = await mountShell(
        <TopicShell panels={{ 'ferret.side': [{ plugin: 'topics', id: 'topic', view: Topics }] }}>
          <PageCoveredProvider value={true}>
            <FerretWorkspace
              chat={
                <OverlayOwnChatProvider value={chat === 'zoe' ? `${DAEMON}/zoe` : null}>
                  <Page {...props()} />
                </OverlayOwnChatProvider>
              }
              daemon={DAEMON}
              subject={chat}
            />
          </PageCoveredProvider>
        </TopicShell>,
      );
      const { container } = mounted;
      if (stacked)
        container.querySelector<HTMLElement>('.fy-ferret-row')?.style.setProperty('flex-direction', 'column');
      const went = await wentTo(async () => await click(container, '[data-open-topic]'));
      return { asked: [...new Set(asked)], went };
    };
    const inTheChat = [`/d/${DAEMON}/ferrets/zoe/chat?topic=A12&page=status`];

    it('opens the topic beside the item on a window with room for the side column: the item and its address stay', async () => {
      expect(await press({})).toEqual({ asked: ['A12/status'], went: [] });
      expect(here()).toBe(ITEM);
    });

    it('goes to the chat with the topic open, one step on, on a phone (one place there), and so Back is the item', async () => {
      expect((await press({ width: 390 })).went).toEqual(inTheChat);
    });

    it('does the same on a narrow window, where the column stands below the chat and the item could cover it', async () => {
      expect((await press({ width: 800, stacked: true })).went).toEqual(inTheChat);
    });

    it('goes to the topic’s ferret’s chat when the item lies over another ferret’s, whose Topic tab is that one’s own', async () => {
      expect((await press({ chat: 'kai' })).went).toEqual(inTheChat);
    });
  });
});
