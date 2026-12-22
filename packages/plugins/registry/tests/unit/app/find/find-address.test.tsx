import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  installManualClock,
  interact,
  type ManualClock,
  mount,
  noteClientDaemon,
  RouterProvider,
} from '@ferretry/app/testing';
import type { ScreenProps } from '@ferretry/kernel/manifest';
import { Suspense } from 'react';
import { EMPTY_FILTER } from '../../../../app/features/find/find-model.ts';
import { findAddressOf, readFindAddress } from '../../../../app/lib/find-address.ts';
import { createFindScreen } from '../../../../app/views/find-views.tsx';
import { click, settle, typeInto } from '../support/dom-form.ts';
import { item, page } from '../support/find-fake.ts';

const q = (selector: string): HTMLElement | null => document.querySelector<HTMLElement>(selector);
const all = (selector: string): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(selector)];
const SCREEN_PROPS = { params: {} } as unknown as ScreenProps;
const here = (): string => `${globalThis.location.pathname}${globalThis.location.search}`;

describe('the address of Find', () => {
  it('writes only what narrows the search, and reads the same filter back', () => {
    expect(findAddressOf('/find', EMPTY_FILTER)).toBe('/find');
    const filter = { q: 'pdf forms', kind: 'mcp', list: 'mine', downloaded: true } as const;
    expect(findAddressOf('/find', filter)).toBe('/find?q=pdf+forms&kind=mcp&list=mine&downloaded=true');
    expect(readFindAddress(findAddressOf('/find', filter).split('?')[1] ?? '')).toEqual(filter);
    expect(readFindAddress('')).toEqual(EMPTY_FILTER);
  });

  it('ignores what it does not know, and anything else on the address', () => {
    expect(readFindAddress('?kind=nope&list=%20%22bad&downloaded=1&folder=/etc&q=ok')).toEqual({
      ...EMPTY_FILTER,
      q: 'ok',
    });
    expect(readFindAddress('?kind=all&list=all&downloaded=false')).toEqual(EMPTY_FILTER);
    expect(readFindAddress(`?q=${'x'.repeat(500)}`).q).toHaveLength(200);
  });
});

describe('Find through the shell’s router', () => {
  const asked: URLSearchParams[] = [];
  const client = {
    call: async (key: string, init?: { query?: Record<string, string> }) => {
      if (key !== 'GET /v1/registry-find') throw new Error(`unexpected ${key}`);
      asked.push(new URLSearchParams(init?.query ?? {}));
      return page([item(1, { name: `hit-${init?.query?.q ?? 'all'}` })]);
    },
  } as never;
  noteClientDaemon(client, 'alpha');

  beforeEach(() => {
    asked.length = 0;
    document.body.replaceChildren();
  });
  let clock: ManualClock | undefined;
  afterEach(() => {
    clock?.restore();
    clock = undefined;
    globalThis.history.replaceState(null, '', '/');
  });

  async function show() {
    const Screen = createFindScreen(client);
    return await mount(
      <RouterProvider>
        <Suspense fallback={null}>
          <Screen {...SCREEN_PROPS} />
        </Suspense>
      </RouterProvider>,
    );
  }

  it('a refresh lands on the same search: the address is read, the box shows it, and it is what is asked', async () => {
    globalThis.history.replaceState(null, '', '/d/alpha/registry/find?q=pdf&kind=mcp&downloaded=true');
    const view = await show();
    await settle();
    expect((q('[data-find-search]') as HTMLInputElement).value).toBe('pdf');
    expect(q('[data-find-chip="mcp"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(q('[data-find-downloaded]')?.getAttribute('aria-pressed')).toBe('true');
    expect(asked[0]?.get('q')).toBe('pdf');
    expect(asked[0]?.get('kind')).toBe('mcp');
    expect(asked[0]?.get('installed')).toBe('true');
    await view.unmount();
  });

  it('typing replaces the entry, picking a filter adds one, and Back undoes the pick', async () => {
    globalThis.history.replaceState(null, '', '/d/alpha/registry/find');
    clock = installManualClock();
    const view = await show();
    await settle();
    const before = globalThis.history.length;
    await typeInto(q('[data-find-search]'), 'jq');
    await settle();
    await interact(() => clock?.advance(300));
    await settle();
    expect(here()).toBe('/d/alpha/registry/find?q=jq');
    expect(globalThis.history.length).toBe(before);
    await click(q('[data-find-chip="skill"]'));
    await settle();
    expect(here()).toBe('/d/alpha/registry/find?q=jq&kind=skill');
    expect(globalThis.history.length).toBe(before + 1);
    expect(asked.at(-1)?.get('kind')).toBe('skill');
    await interact(async () => {
      globalThis.history.back();
      await new Promise(resolve => setImmediate(resolve));
    });
    await settle();
    expect(here()).toBe('/d/alpha/registry/find?q=jq');
    expect(q('[data-find-chip="skill"]')?.getAttribute('aria-pressed')).toBe('false');
    expect((q('[data-find-search]') as HTMLInputElement).value).toBe('jq');
    expect(asked.at(-1)?.get('kind')).toBeNull();
    expect(all('[data-find-row]')).toHaveLength(1);
    await view.unmount();
  });

  it('Back after leaving Find returns to the search that was left', async () => {
    globalThis.history.replaceState(null, '', '/d/alpha/registry/find?q=ripgrep&list=mine');
    const view = await show();
    await settle();
    await interact(async () => {
      globalThis.history.pushState(null, '', '/d/alpha/registry/registries');
      globalThis.history.back();
      await new Promise(resolve => setImmediate(resolve));
    });
    await settle();
    expect(here()).toBe('/d/alpha/registry/find?q=ripgrep&list=mine');
    expect((q('[data-find-search]') as HTMLInputElement).value).toBe('ripgrep');
    await view.unmount();
  });

  it('a shared address opens the shared search, and an unknown word on it is ignored', async () => {
    globalThis.history.replaceState(null, '', '/d/alpha/registry/find?q=notes&kind=wat&token=secret');
    const view = await show();
    await settle();
    expect((q('[data-find-search]') as HTMLInputElement).value).toBe('notes');
    expect(asked[0]?.get('kind')).toBeNull();
    expect(asked[0]?.has('token')).toBe(false);
    await view.unmount();
  });
});
