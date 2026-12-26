/**
 * THE TOPIC TAB IS THERE FROM THE START beside a ferret's chat: right after Chat, on a phone's row and in the wide side column, with no panel
 * mounted for it (so nothing is read) until it is pressed. Where the machine says Topics is off there is no trace of it.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { implementApp, type PanelProps } from '@ferretry/kernel/manifest';
import { FerretWorkspace } from '../../../src/shell/ferret-workspace.tsx';
import { announcePanelReveal, showTopicHere, topicAddress } from '../../../src/shell/panel-reveal.ts';
import { sidePaneOpen } from '../../../src/shell/side-pane-open.ts';
import { WorkspaceInstances } from '../../../src/shell/workspace-instances.ts';
import { interact, type Mounted } from '../../support/dom.ts';
import { bootApp, entryOf, manifestOf, settle } from './frame-fixtures.tsx';

let drawn = 0;
const part = (id: string, screens: readonly string[], panels: readonly string[]) => {
  const manifest = manifestOf(id, {
    ui: {
      screens: screens.map(screen => ({ id: screen, path: screen, nav: { label: screen, order: 1 } })),
      panels: panels.map((panel, order) => ({ id: panel, slot: 'ferret.side', order })),
    },
  });
  return entryOf(
    manifest,
    implementApp(manifest, {
      build: () => ({
        screens: Object.fromEntries(
          screens.map(screen => [screen, () => <FerretWorkspace chat={<p>the chat</p>} daemon="d1" subject="zoe" />]),
        ),
        panels: Object.fromEntries(
          panels.map(panel => [
            panel,
            ({ intent }: PanelProps) => {
              if (panel === 'topic') drawn += 1;
              return (
                <p data-asked={intent && `${intent.action} ${intent.target}`} data-drawn={panel}>
                  {panel}
                </p>
              );
            },
          ]),
        ),
      }),
    } as never),
  );
};
const surfaces = [part('ferretpage', ['page'], []), part('topics', [], ['topic']), part('terminals', [], ['console'])];

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
  drawn = 0;
  sidePaneOpen.set(false);
});

const open = async (off: readonly string[] = [], path = '/d/d1/page') => {
  const app = await bootApp({ surfaces, machines: ['d1'], path, off: { d1: [...off] } });
  view = app.view;
  await interact(() => sidePaneOpen.set(true));
  await settle();
  return app.view.container as HTMLElement;
};
const row = (root: ParentNode): (string | null)[] =>
  [...root.querySelectorAll('[data-phone-chip]')].map(each => each.getAttribute('data-phone-chip'));

describe('the Topic tab', () => {
  test('stands right after Chat, is not drawn until it is pressed, and the column still opens on the Console', async () => {
    const root = await open();
    expect(row(root)).toEqual(['chat', 'topics.topic', 'terminals.console']);
    expect(root.querySelector('[data-phone-chip="terminals.console"]')?.getAttribute('aria-selected')).toBe('true');
    expect(drawn).toBe(0);
    await interact(() => root.querySelector<HTMLElement>('[data-phone-chip="topics.topic"]')?.click());
    await settle();
    expect(root.querySelector('[data-drawn="topic"]')).not.toBeNull();
  });

  test('is not there at all where the machine has Topics switched off', async () => {
    const root = await open(['topics']);
    expect(row(root)).toEqual(['chat', 'terminals.console']);
    expect(root.querySelector('[data-panel="topics.topic"]')).toBeNull();
  });
});

describe('a topic pressed in the chat', () => {
  const at = { daemon: 'd1', ferret: 'zoe', topic: 'A12' };
  test('opens the side column on the Topic tab with that topic, and the tab stays the one tab', async () => {
    const root = await open();
    await interact(() => sidePaneOpen.set(false));
    let shown = false;
    await interact(() => {
      shown = showTopicHere(at);
    });
    await settle();
    expect(shown).toBe(true);
    expect(sidePaneOpen.get()).toBe(true);
    expect(root.querySelector('[data-drawn="topic"]')?.getAttribute('data-asked')).toBe('show-topic A12');
    expect(row(root)).toEqual(['chat', 'topics.topic', 'terminals.console']);
    expect(root.querySelector('[data-phone-chip="topics.topic"]')?.getAttribute('aria-selected')).toBe('true');
  });

  test('and a page a ferret opened are two different requests, for every panel hears both', async () => {
    const root = await open();
    await interact(() => announcePanelReveal({ daemon: 'd1', ferret: 'zoe', panel: 'terminals.console', page: 'p7' }));
    await settle();
    expect(root.querySelector('[data-drawn="console"]')?.getAttribute('data-asked')).toBe('show-page p7');
    await interact(() => void showTopicHere(at));
    await settle();
    expect(root.querySelector('[data-drawn="console"]')?.getAttribute('data-asked')).toBe('show-topic A12');
  });

  test('is not shown here for another ferret, nor where Topics is off: the caller goes to its address', async () => {
    await open();
    expect(showTopicHere({ ...at, ferret: 'kai' })).toBe(false);
    await view?.unmount();
    await open(['topics']);
    expect(showTopicHere(at)).toBe(false);
  });
});

describe('an address that names a topic', () => {
  test('is the chat of the topic’s own ferret, or the topic’s own page when no ferret leads it', () => {
    expect(topicAddress({ daemon: 'd1', ferret: 'zoe', topic: 'A12' })).toBe('/d/d1/ferrets/zoe/chat?topic=A12');
    expect(topicAddress({ daemon: 'd1', ferret: undefined, topic: 'A12' })).toBe('/d/d1/topic/A12');
    const page = { daemon: 'd1', topic: 'A12', page: 'plan' };
    expect(topicAddress({ ...page, ferret: 'zoe' })).toBe('/d/d1/ferrets/zoe/chat?topic=A12&page=plan');
    expect(topicAddress({ ...page, ferret: undefined })).toBe('/d/d1/topic/A12?tab=page:plan');
  });

  test('opens the topic beside the chat, once: a tab the reader goes to afterwards is not taken from them', async () => {
    const root = await open([], '/d/d1/page?topic=A12');
    expect(sidePaneOpen.get()).toBe(true);
    expect(root.querySelector('[data-drawn="topic"]')?.getAttribute('data-asked')).toBe('show-topic A12');
    expect(root.querySelector('[data-phone-chip="topics.topic"]')?.getAttribute('aria-selected')).toBe('true');
    await interact(() => root.querySelector<HTMLElement>('[data-phone-chip="terminals.console"]')?.click());
    await settle();
    expect(root.querySelector('[data-phone-chip="terminals.console"]')?.getAttribute('aria-selected')).toBe('true');
  });

  test('names the page of the topic it wants, here as in a press', async () => {
    const root = await open([], '/d/d1/page?topic=A12&page=plan');
    const asked = (): string | null | undefined =>
      root.querySelector('[data-drawn="topic"]')?.getAttribute('data-asked');
    expect(asked()).toBe('show-topic A12/plan');
    await interact(() => void showTopicHere({ daemon: 'd1', ferret: 'zoe', topic: 'A12', page: 'notes' }));
    await settle();
    expect(asked()).toBe('show-topic A12/notes');
    await view?.unmount();
    const odd = await open([], '/d/d1/page?topic=A12&page=../x');
    expect(odd.querySelector('[data-drawn="topic"]')?.getAttribute('data-asked')).toBe('show-topic A12');
  });

  test('that is no topic’s number asks for nothing', async () => {
    const root = await open([], '/d/d1/page?topic=../x');
    expect(root.querySelector('[data-drawn="topic"]')).toBeNull();
  });

  test('where Topics is off goes to the topic’s own page, which says so', async () => {
    await open(['topics'], '/d/d1/page?topic=A12');
    expect(window.location.pathname).toBe('/d/d1/topic/A12');
    await view?.unmount();
    await open(['topics'], '/d/d1/page?topic=A12&page=plan');
    expect(window.location.pathname + window.location.search).toBe('/d/d1/topic/A12?tab=page:plan');
  });
});

describe('a tab that stands in the store', () => {
  const topic = { key: 'topics.topic', panel: 'topics.topic', label: 'Topics' };
  const shell = { key: 'terminals.terminals:dev', panel: 'terminals.terminals', label: 'dev' };
  test('goes first, once: one the person closed stays closed', async () => {
    const store = new WorkspaceInstances();
    store.open(shell);
    store.stand(topic);
    expect(store.list()).toEqual([topic, shell]);
    await store.close(topic.key);
    store.stand(topic);
    expect(store.list()).toEqual([shell]);
  });
  test('goes with its panel, stands again when the panel is back, and is never there twice', () => {
    const store = new WorkspaceInstances();
    store.unstand(topic.key);
    store.stand(topic);
    store.unstand(topic.key);
    expect(store.list()).toEqual([]);
    store.open(topic);
    store.stand(topic);
    expect(store.list()).toEqual([topic]);
  });
});
