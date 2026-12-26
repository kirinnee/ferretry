import { NeedsBoard, useNeedsTotal } from '@ferretry/app';
import { ensureDom, interact, mount } from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { describe, expect, test } from 'bun:test';
import { DaemonUpdateViewSchema, planUpdate, UpdateAvailable } from '../../../contract/index.ts';
import { createUpdatesHomeStore, updatesHomeStore } from '../../../app/lib/home-read.ts';
import { updatesFact, updatesNeed } from '../../../app/lib/home-words.ts';
import { createFootPanel, createNeedsPanel } from '../../../app/views/updates-home.tsx';

ensureDom();
const LATEST = { version: '5.0.1', url: 'https://github.com/kirinnee/ferretry/releases/tag/v5.0.1' };
const profile = { kind: 'nix-profile', element: 'ferretry' } as const;
const view = (overrides: Record<string, unknown> = {}) =>
  DaemonUpdateViewSchema.parse({
    current: '5.0.0',
    method: profile,
    plan: planUpdate(profile, { product: 'ferretry', clientName: 'fy' }),
    check: { state: 'ok', checkedAt: '2026-10-18T09:00:00.000Z', latest: LATEST },
    available: true,
    midTurn: 0,
    autoInstall: false,
    job: null,
    ...overrides,
  });
const current = () =>
  view({
    available: false,
    check: { state: 'ok', checkedAt: '2026-10-18T09:00:00.000Z', latest: { ...LATEST, version: '5.0.0' } },
  });

describe('the words', () => {
  test('a computer that is behind has a line, and its version at the foot', () => {
    expect(updatesNeed(view())).toMatchObject({ title: 'Update to 5.0.1 is ready' });
    expect(updatesFact(view())).toEqual({ tone: 'warn', words: 'Ferretry 5.0.0, update ready' });
  });
  test('a preview: behind is a line, and what nobody could see is not called up to date', () => {
    const preview = (previewBehind: boolean | null) =>
      view({ check: { state: 'never' }, available: false, previewBehind });
    expect(updatesNeed(preview(true))?.title).toBe('A newer version is there');
    expect(updatesFact(preview(true))).toEqual({ tone: 'warn', words: 'Ferretry 5.0.0, update ready' });
    expect(updatesNeed(preview(false))).toBeUndefined();
    expect(updatesFact(preview(false)).words).toBe('Ferretry 5.0.0, up to date');
    expect(updatesFact(preview(null)).words).toBe('Ferretry 5.0.0, not checked for updates yet');
  });
  test('says what is happening while an update runs', () => {
    const need = updatesNeed(
      view({ job: { state: 'running', target: '5.0.1', startedAt: '2026-10-18T09:00:00.000Z' } }),
    );
    expect(need?.why).toBe('Updating to 5.0.1.');
  });
  test('says nothing when current, never checked, or the check failed with nothing known', () => {
    expect(updatesNeed(current())).toBeUndefined();
    expect(updatesNeed(view({ available: true, check: { state: 'never' } }))).toBeUndefined();
    expect(updatesFact(current())).toEqual({ tone: 'ok', words: 'Ferretry 5.0.0, up to date' });
    expect(updatesFact(view({ available: false, check: { state: 'never' } }))).toEqual({
      tone: 'ok',
      words: 'Ferretry 5.0.0, not checked for updates yet',
    });
    expect(
      updatesFact(
        view({
          available: false,
          check: { state: 'failed', checkedAt: '2026-10-18T09:00:00.000Z', reason: 'offline' },
        }),
      ),
    ).toEqual({ tone: 'warn', words: 'Ferretry 5.0.0, could not check for updates' });
  });
});

describe('no release yet', () => {
  test('the quiet fact says no 5.x release yet, in the ok tone, not "could not check"', () => {
    const none = view({
      available: false,
      check: {
        state: 'failed',
        checkedAt: '2026-10-18T09:00:00.000Z',
        reason: 'No 5.x release found yet. This looks like a test build.',
      },
    });
    expect(updatesFact(none)).toEqual({ tone: 'ok', words: 'Ferretry 5.0.0, no 5.x release yet' });
    expect(updatesNeed(none)).toBeUndefined();
  });
});

const clientOf = (answer: () => unknown) => {
  const calls: string[] = [];
  const listeners = new Set<() => void>();
  const client = {
    calls,
    emit: () => {
      for (const listener of listeners) listener();
    },
    call: async (route: string) => {
      calls.push(route);
      return answer();
    },
    subscribe: (event: { name: string }, listener: () => void) => {
      if (event.name === UpdateAvailable.name) listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return client as unknown as PluginClient & typeof client;
};
const settle = async (): Promise<void> => interact(() => new Promise(resolve => setTimeout(resolve, 10)));

describe('the shared read', () => {
  test('reads once for two readers, again on an event, and stops with the last', async () => {
    const client = clientOf(() => view());
    const store = createUpdatesHomeStore(client);
    const first = store.subscribe(() => undefined);
    const second = store.subscribe(() => undefined);
    expect(store.snapshot()).toEqual({ kind: 'reading' });
    await settle();
    expect(client.calls).toHaveLength(1);
    client.emit();
    await settle();
    expect(client.calls).toHaveLength(2);
    first();
    second();
    client.emit();
    await settle();
    expect(client.calls).toHaveLength(2);
  });
  test('is failed when the first read fails, and keeps a good read when a later one fails', async () => {
    let fail = true;
    const client = clientOf(() => {
      if (fail) throw new Error('down');
      return view();
    });
    const store = createUpdatesHomeStore(client);
    store.subscribe(() => undefined);
    await settle();
    expect(store.snapshot()).toEqual({ kind: 'failed' });
    fail = false;
    client.emit();
    await settle();
    expect(store.snapshot().kind).toBe('ok');
    fail = true;
    client.emit();
    await settle();
    expect(store.snapshot().kind).toBe('ok');
  });
  test('is one store per client', () => {
    const client = clientOf(() => view());
    expect(updatesHomeStore(client)).toBe(updatesHomeStore(client));
  });
});

function Count() {
  const { count, reading, failed } = useNeedsTotal();
  return <p data-count>{`${reading ? 'reading' : String(count)}|${failed.join(',')}`}</p>;
}

describe('the places', () => {
  const draw = async (client: PluginClient) => {
    const Needs = createNeedsPanel(client);
    const Foot = createFootPanel(client);
    return await mount(
      <NeedsBoard>
        <Count />
        <Needs />
        <Foot />
      </NeedsBoard>,
    );
  };
  const text = (v: Awaited<ReturnType<typeof mount>>): string =>
    v.container.querySelector('[data-count]')?.textContent ?? '';

  test('reading: no number yet', async () => {
    const v = await draw(clientOf(() => new Promise(() => undefined)));
    expect(text(v)).toBe('reading|');
    await v.unmount();
  });
  test('nothing: no line, "up to date" at the foot, one read', async () => {
    const client = clientOf(() => current());
    const v = await draw(client);
    await settle();
    expect(text(v)).toBe('0|');
    expect(v.container.querySelector('.fy-need')).toBeNull();
    expect(v.container.querySelector('.fy-quiet')?.textContent).toBe('Ferretry 5.0.0, up to date');
    expect(client.calls).toHaveLength(1);
    await v.unmount();
  });
  test('some: one line with a Look button, counted', async () => {
    const v = await draw(clientOf(() => view()));
    await settle();
    expect(text(v)).toBe('1|');
    expect(v.container.querySelector('.fy-need')?.textContent).toContain('Update to 5.0.1 is ready');
    expect(v.container.querySelector('.fy-need button')?.textContent).toBe('Look');
    await v.unmount();
  });
  test('failed: says what could not be checked, no foot fact', async () => {
    const v = await draw(
      clientOf(() => {
        throw new Error('down');
      }),
    );
    await settle();
    expect(text(v)).toBe('0|updates');
    expect(v.container.querySelector('.fy-quiet')).toBeNull();
    await v.unmount();
  });
});
