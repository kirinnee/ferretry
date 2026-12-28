/**
 * Where the page of a project stands when another tab opens: at its top after a press, where it was left after Back, Forward and a
 * reload, and untouched by a drawing of the same tab. The shell's own scroll memory runs around the real page.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { type ReactNode, useRef } from 'react';
import { ScrollMemory, useRouter, useRouteScrollMemory } from '@ferretry/app';
import {
  ensureDom,
  interact,
  type Mounted,
  mount,
  must,
  RouterProvider,
  settleUntil,
  WithAppHooks,
} from '@ferretry/app/testing';
import { PROJECTS_INSIGHTS_HOOK } from '../../../contract/index.ts';
import type { ProjectsClient } from '../../../app/lib/client.ts';
import { ProjectDetailPage } from '../../../app/views/project-detail.tsx';
import { clickEvent, ferret, PROJECT, SWITCH_OFF, scripted } from './support/client.ts';

ensureDom();

const SIZES = { scrollHeight: 8000, clientHeight: 800 } as const;
const before = Object.entries(SIZES).map(
  ([name]) => [name, Object.getOwnPropertyDescriptor(Element.prototype, name)] as const,
);
/** A long page in a small window. Only the page itself is long: the line that stands there while it loads holds no place. */
const longPage = (): void => {
  for (const [name, value] of Object.entries(SIZES))
    Object.defineProperty(Element.prototype, name, {
      configurable: true,
      get(this: Element) {
        return this.hasAttribute('data-project-detail') ? value : 0;
      },
    });
};
let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  for (const [name, own] of before)
    if (own === undefined) Reflect.deleteProperty(Element.prototype, name);
    else Object.defineProperty(Element.prototype, name, own);
});

/** What the tab's own storage does for a reload. */
const storage = () => {
  const held = new Map<string, string>();
  return {
    getItem: (key: string) => held.get(key) ?? null,
    setItem: (key: string, value: string) => void held.set(key, value),
    removeItem: (key: string) => void held.delete(key),
  };
};

function Region({ memory, children }: { readonly memory: ScrollMemory; readonly children: ReactNode }) {
  const region = useRef<HTMLDivElement>(null);
  useRouteScrollMemory(region, useRouter().entryKey, memory);
  return <div ref={region}>{children}</div>;
}

const client = (): ProjectsClient =>
  scripted({
    'GET /v1/projects': [PROJECT],
    'GET /v1/ferrets': ['a', 'b', 'c', 'd', 'e'].map(name => ferret(name, PROJECT.path)),
    'GET /v1/board/projects/:projectId/switch': SWITCH_OFF,
  });

const PRS = { [PROJECTS_INSIGHTS_HOOK]: { title: 'PRs & CI', panel: () => <p>the pull requests</p> } };
const page = (one: ProjectsClient, memory: ScrollMemory, hooks: Record<string, unknown> = PRS) => (
  <WithAppHooks provided={hooks}>
    <RouterProvider>
      <Region memory={memory}>
        <ProjectDetailPage client={one} daemon="workstation" projectId={PROJECT.id} />
      </Region>
    </RouterProvider>
  </WithAppHooks>
);

const at = (tab: string): void =>
  window.history.replaceState(null, '', `/d/workstation/projects/${PROJECT.id}?tab=${tab}`);
const box = (): HTMLElement =>
  must(mounted?.container.querySelector<HTMLElement>('[data-project-detail]') ?? null, 'the page');
const opened = async (tab: string): Promise<void> =>
  await settleUntil(
    () => mounted?.container.querySelector(`[data-project-tabpanel="${tab}"]`) != null,
    `the tab ${tab}`,
    interact,
  );
/** The person scrolls, and the shell's next frame notes it. */
const scrollTo = async (top: number): Promise<void> => {
  await interact(async () => {
    box().scrollTop = top;
    box().dispatchEvent(new Event('scroll'));
    await new Promise<void>(done => requestAnimationFrame(() => done()));
  });
};
const press = async (what: string): Promise<void> => {
  await settleUntil(() => mounted?.container.querySelector(what) != null, what, interact);
  await interact(() => must(mounted?.container.querySelector(what) ?? null, what).dispatchEvent(clickEvent()));
};

describe('where a project page stands when another tab opens', () => {
  it('opens another tab at its top from a link far down, and Back and Forward return to where each was left', async () => {
    longPage();
    at('overview');
    mounted = await mount(page(client(), new ScrollMemory(storage())));
    await opened('overview');
    await scrollTo(600);
    await press('[data-overview-all="ferrets"]');
    await opened('ferrets');
    expect(box().scrollTop).toBe(0);
    await scrollTo(250);
    await interact(() => window.history.back());
    await opened('overview');
    expect(box().scrollTop).toBe(600);
    await interact(() => window.history.forward());
    await opened('ferrets');
    expect(box().scrollTop).toBe(250);
  });

  it('stays where it is when the same tab is drawn again', async () => {
    longPage();
    at('ferrets');
    const one = client();
    const memory = new ScrollMemory(storage());
    mounted = await mount(page(one, memory));
    await opened('ferrets');
    await scrollTo(600);
    await mounted.render(page(one, memory, {}));
    expect(mounted.container.querySelector('[data-project-tab="prs"]')).toBeNull();
    expect(box().scrollTop).toBe(600);
  });

  it('keeps its place over a reload, also when the plugin of its tab comes a moment later', async () => {
    longPage();
    at('prs');
    const kept = storage();
    mounted = await mount(page(client(), new ScrollMemory(kept)));
    await opened('prs');
    await scrollTo(600);
    await mounted.unmount();
    const one = client();
    const memory = new ScrollMemory(kept);
    mounted = await mount(page(one, memory, {}));
    await opened('overview');
    expect(box().scrollTop).toBe(600);
    await mounted.render(page(one, memory));
    await opened('prs');
    expect(box().scrollTop).toBe(600);
  });
});
