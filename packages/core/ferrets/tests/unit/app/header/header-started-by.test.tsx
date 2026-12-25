/** "Started by <parent>" in a helper's header (owner, 22 Dec: auto ferrets should see their parents). */
import { afterEach, describe, expect, it } from 'bun:test';
import type { PanelProps } from '@ferretry/kernel/manifest';
import type { ComponentType } from 'react';
import { noteClientDaemon, RouterProvider } from '@ferretry/app/testing';
import { createNamePanel } from '../../../../app/views/header.tsx';
import type { LiveFerretsClient } from '../../../../app/lib/client.ts';
import type { FerretSummary } from '../../../../contract/index.ts';
import { interact, type Mounted, mount } from '../support/dom.ts';
import { ferretSummary } from './support.ts';

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

/** A client that answers `GET /v1/ferrets/:ferretId` by the id asked, and says it is built for daemon `alpha`. */
const clientOf = (ferrets: readonly FerretSummary[], asked: string[] = []): LiveFerretsClient => {
  const client = {
    call: async <Answer = unknown>(_route: string, init?: { params?: { ferretId?: string } }): Promise<Answer> => {
      const id = init?.params?.ferretId ?? '';
      asked.push(id);
      const found = ferrets.find(ferret => ferret.id === id);
      if (found === undefined) throw Object.assign(new Error('not found'), { status: 404 });
      return found as Answer;
    },
    subscribe: (() => () => undefined) as never,
  } as LiveFerretsClient;
  noteClientDaemon(client, 'alpha');
  return client;
};

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 8; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
};

const drawName = async (client: LiveFerretsClient, subject: string): Promise<Element> => {
  const Name = createNamePanel(client) as ComponentType<PanelProps>;
  mounted = await mount(
    <RouterProvider>
      <Name subject={subject} />
    </RouterProvider>,
  );
  await settle();
  return mounted.container;
};

describe('the header of a ferret somebody started', () => {
  it('says "started by <parent>" as a link to the parent’s chat, with the parent read by its own id', async () => {
    // Arrange
    const asked: string[] = [];
    const parent = ferretSummary('lead-1', { name: 'ada', title: 'Ship the pack graph' });
    const child = ferretSummary('child-1', { name: 'bea', title: 'Check the layout', parent: 'lead-1' as never });

    // Act
    const root = await drawName(clientOf([parent, child], asked), 'child-1');

    // Assert
    const line = root.querySelector('[data-ferret-started-by]');
    expect(line?.textContent).toContain('started by');
    const link = root.querySelector('[data-ferret-started-by-link]');
    expect(link?.textContent).toBe('Ship the pack graph');
    expect(link?.getAttribute('href')).toContain('/ferrets/lead-1/chat');
    expect(asked).toContain('lead-1');
  });

  it('marks an auto ferret as one, and an interactive one it does not', async () => {
    const parent = ferretSummary('lead-1', { title: 'Lead task' });
    const auto = ferretSummary('child-1', { parent: 'lead-1' as never, mode: 'auto' });
    const person = ferretSummary('child-2', { parent: 'lead-1' as never, mode: 'interactive' });

    const autoRoot = await drawName(clientOf([parent, auto, person]), 'child-1');
    expect(autoRoot.querySelector('.fy-ferret-startedby__auto')?.textContent).toBe('Auto ferret');
    await mounted?.unmount();

    const personRoot = await drawName(clientOf([parent, auto, person]), 'child-2');
    expect(personRoot.querySelector('[data-ferret-started-by]')).not.toBeNull();
    expect(personRoot.querySelector('.fy-ferret-startedby__auto')).toBeNull();
  });

  it('says nothing about a ferret nobody started', async () => {
    const root = await drawName(clientOf([ferretSummary('lead-1')]), 'lead-1');
    expect(root.querySelector('[data-ferret-started-by]')).toBeNull();
    expect(root.querySelector('h1')).not.toBeNull();
  });

  it('draws no broken link when the parent cannot be read: the title still shows', async () => {
    const orphan = ferretSummary('child-1', { title: 'Alone', parent: 'gone' as never });
    const root = await drawName(clientOf([orphan]), 'child-1');
    expect(root.querySelector('h1')?.textContent).toBe('Alone');
    expect(root.querySelector('[data-ferret-started-by]')).toBeNull();
  });
});

describe('an Auto ferret nobody’s ferret started says it works alone', () => {
  it('shows "Works alone: asks through Ferretry" for an Auto ferret with no parent, and not for an interactive or unmarked one', async () => {
    const auto = ferretSummary('a-1', { mode: 'auto' });
    const person = ferretSummary('p-1', { mode: 'interactive' });
    const unmarked = ferretSummary('u-1');
    const all = [auto, person, unmarked];

    const autoRoot = await drawName(clientOf(all), 'a-1');
    expect(autoRoot.querySelector('[data-ferret-works-alone]')?.textContent).toBe('Works alone: asks through Ferretry');
    await mounted?.unmount();
    const personRoot = await drawName(clientOf(all), 'p-1');
    expect(personRoot.querySelector('[data-ferret-works-alone]')).toBeNull();
    await mounted?.unmount();
    const unmarkedRoot = await drawName(clientOf(all), 'u-1');
    expect(unmarkedRoot.querySelector('[data-ferret-works-alone]')).toBeNull();
  });

  it('keeps "Auto ferret, started by <parent>" for a helper and adds no second line', async () => {
    const parent = ferretSummary('lead-1', { title: 'Lead task' });
    const helper = ferretSummary('child-1', { parent: 'lead-1' as never, mode: 'auto' });
    const root = await drawName(clientOf([parent, helper]), 'child-1');
    expect(root.querySelector('[data-ferret-started-by]')).not.toBeNull();
    expect(root.querySelector('[data-ferret-works-alone]')).toBeNull();
  });

  it('is a short form on a phone, with the whole words as its tooltip', async () => {
    const { WorksAlone, WORKS_ALONE_WORDS } = await import('../../../../app/features/header/started-by.tsx');
    mounted = await mount(<WorksAlone compact={true} />);
    const line = mounted.container.querySelector('[data-ferret-works-alone]');
    expect(line?.hasAttribute('data-compact')).toBe(true);
    expect(line?.textContent).toBe('Works alone');
    expect(line?.getAttribute('title')).toBe(WORKS_ALONE_WORDS);
  });
});

describe('the line on a phone', () => {
  it('is a short form that can shrink: an arrow and the parent’s title, with the words as its label', async () => {
    const { StartedBy } = await import('../../../../app/features/header/started-by.tsx');
    mounted = await mount(
      <RouterProvider>
        <StartedBy auto={true} compact={true} href="/d/alpha/ferrets/lead-1/chat" name="Ship the pack graph" />
      </RouterProvider>,
    );
    const line = mounted.container.querySelector('[data-ferret-started-by]');
    expect(line?.hasAttribute('data-compact')).toBe(true);
    expect(line?.textContent).toBe('↑Ship the pack graph');
    const link = mounted.container.querySelector('[data-ferret-started-by-link]');
    expect(link?.getAttribute('aria-label')).toBe('Auto ferret, started by Ship the pack graph');
    expect(mounted.container.querySelector('.fy-ferret-startedby__auto')).toBeNull();
  });
});
