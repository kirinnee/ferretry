/** One page of a topic inside an item: drawn as the topic draws it, and "Open topic" on its first line leads to the whole topic beside its ferret's chat. */
import { afterEach, describe, expect, it } from 'bun:test';
import { FerretWorkspace } from '@ferretry/app';
import { ensureDom, type Mounted } from '@ferretry/app/testing';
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
});
