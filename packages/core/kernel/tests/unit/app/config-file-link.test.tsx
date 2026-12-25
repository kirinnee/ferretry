/**
 * SETTINGS › FILES answers the file an address names (`?file=logins/work.yaml`), once, when the machine has that file or a held
 * request on it: another screen's link to ONE file (Settings › Runtimes' card of login files). A file with a held request lands on
 * that request's ROW, never on its Confirm button, because Confirm acts at the first press and a second Enter on the link that brought
 * the person here (or Enter held down) must never approve a change or take a login away unread. Any other file opens its editor. A
 * path the machine has nothing on opens nothing.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, mount, must, pressKey } from '@ferretry/app/testing';
import { createElement } from 'react';
import { ConfigFilesSurface } from '../../../app/config-files/panel.tsx';
import { recordingClient } from '../../support/app-client.ts';

const file = (path: string, state: string) => ({ path, kind: 'logins', state });
const held = (path: string, extra: object = {}) => ({
  path,
  etag: `e-${path}`,
  changes: ['a made-up change'],
  ...extra,
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 30; turn += 1) await Promise.resolve();
  });
};

const open = async (
  search: string,
  status: { readonly files: readonly object[]; readonly pending: readonly object[] },
) => {
  ensureDom();
  window.history.pushState({}, '', `/d/box/settings/kernel/files${search}`);
  const { client, calls } = recordingClient(route => {
    if (route === 'GET /v1/config/status') return { directory: '/h/config', issues: [], ...status };
    if (route === 'GET /v1/config/file')
      return { path: 'logins/work.yaml', exists: true, text: 'name: work\n', etag: 'e1' };
    return {};
  });
  const view = await mount(createElement(ConfigFilesSurface, { client }));
  await settle();
  return { view, calls };
};

const rowOf = (container: HTMLElement, path: string): HTMLElement =>
  must(container.querySelector<HTMLElement>(`[data-config-pending="${path}"]`), `the request on ${path}`);

afterEach(() => {
  window.history.pushState({}, '', '/');
});

describe('a link to one file in Settings › Files', () => {
  it('opens the editor of a file with no held request, when the machine has it', async () => {
    const { view } = await open('?file=logins%2Fwork.yaml', {
      files: [file('logins/work.yaml', 'invalid')],
      pending: [],
    });

    expect(view.container.querySelector('[data-config-editor="logins/work.yaml"]')).not.toBeNull();
    await view.unmount();
  });

  it('lands a file with a held request on its ROW, not on Confirm, and opens no editor over it', async () => {
    const { view } = await open('?file=logins%2Fside.yaml', {
      files: [file('logins/side.yaml', 'pending')],
      pending: [held('logins/side.yaml')],
    });

    expect(view.container.querySelector('[data-config-editor]')).toBeNull();
    const row = rowOf(view.container, 'logins/side.yaml');
    expect(document.activeElement).toBe(row);
    expect(row.getAttribute('tabindex')).toBe('-1');
    expect(row.textContent).toContain('This is the request you opened.');
    // Confirm is one Tab away: it exists, and is not what has the focus.
    expect(row.querySelector('[data-config-confirm="logins/side.yaml"]')).not.toBeNull();
    await view.unmount();
  });

  it('Enter pressed twice, or held down, on the page the link opened confirms and discards nothing', async () => {
    const { view, calls } = await open('?file=logins%2Fside.yaml', {
      files: [file('logins/side.yaml', 'pending')],
      pending: [held('logins/side.yaml')],
    });

    // A browser clicks a focused button when Enter goes down; a row that is not a button does nothing.
    const enter = (repeat: boolean): void => {
      const target = must(document.activeElement as HTMLElement | null, 'the focused element');
      pressKey(target, 'Enter', { repeat });
      if (target instanceof HTMLButtonElement) target.click();
    };
    await interact(() => {
      enter(false);
      enter(false);
      for (let held = 0; held < 5; held += 1) enter(true);
    });
    await settle();

    expect(calls.map(call => call.route).filter(route => /confirm|discard/u.test(route))).toEqual([]);
    expect(view.container.querySelector('[data-config-confirm-failed]')).toBeNull();
    await view.unmount();
  });

  it('finds a held REMOVAL also when the file is not in the list (its disk version is absent)', async () => {
    const { view } = await open('?file=logins%2Fside.yaml', {
      files: [file('logins/work.yaml', 'ok')],
      pending: [held('logins/side.yaml', { removal: true, changes: ['takes away the login side'] })],
    });

    expect(view.container.querySelector('[data-config-editor]')).toBeNull();
    expect(document.activeElement).toBe(rowOf(view.container, 'logins/side.yaml'));
    await view.unmount();
  });

  it('with several requests, the one the address names is the one in focus, the last as well as the first', async () => {
    const pending = [held('logins/a.yaml'), held('logins/b.yaml', { removal: true }), held('logins/side.yaml')];
    const files = pending.map(item => file(item.path, 'pending'));

    const last = await open('?file=logins%2Fside.yaml', { files, pending });
    expect(document.activeElement).toBe(rowOf(last.view.container, 'logins/side.yaml'));
    expect(last.view.container.querySelectorAll('[data-config-pending]')).toHaveLength(3);
    expect(last.view.container.textContent?.match(/This is the request you opened\./gu)).toHaveLength(1);
    await last.view.unmount();

    const first = await open('?file=logins%2Fa.yaml', { files, pending });
    expect(document.activeElement).toBe(rowOf(first.view.container, 'logins/a.yaml'));
    await first.view.unmount();
  });

  it('opens nothing for a path the machine has nothing on, and nothing without the address', async () => {
    const status = { files: [file('logins/work.yaml', 'ok')], pending: [] };
    const other = await open('?file=logins%2Fnobody.yaml', status);
    expect(other.view.container.querySelector('[data-config-editor]')).toBeNull();
    expect(other.view.container.textContent).not.toContain('This is the request you opened.');
    await other.view.unmount();

    const none = await open('', status);
    expect(none.view.container.querySelector('[data-config-editor]')).toBeNull();
    await none.view.unmount();
  });
});
