/**
 * SETTINGS › FILES answers the file an address names (`?file=logins/work.yaml`), once, when the machine has that file: another
 * screen's link to ONE file (Settings › Runtimes' card of login files). A file with a held request lands where that request's
 * Allow stands, with Allow in focus; any other file opens its editor. A path the machine does not have opens nothing.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, mount } from '@ferretry/app/testing';
import { createElement } from 'react';
import { ConfigFilesSurface } from '../../../app/config-files/panel.tsx';
import { recordingClient } from '../../support/app-client.ts';

const status = {
  directory: '/h/config',
  files: [
    { path: 'logins/work.yaml', kind: 'logins', state: 'invalid' },
    { path: 'logins/side.yaml', kind: 'logins', state: 'pending' },
  ],
  issues: [],
  pending: [{ path: 'logins/side.yaml', etag: 'e2', changes: ['a made-up change'] }],
};

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 30; turn += 1) await Promise.resolve();
  });
};

const open = async (search: string) => {
  ensureDom();
  window.history.pushState({}, '', `/d/box/settings/kernel/files${search}`);
  const { client } = recordingClient(route => {
    if (route === 'GET /v1/config/status') return status;
    if (route === 'GET /v1/config/file') return { path: 'logins/work.yaml', text: 'name: work\n', etag: 'e1' };
    return {};
  });
  const view = await mount(createElement(ConfigFilesSurface, { client }));
  await settle();
  return view;
};

afterEach(() => {
  window.history.pushState({}, '', '/');
});

describe('a link to one file in Settings › Files', () => {
  it('opens the editor of the file the address names, when the machine has it', async () => {
    const view = await open('?file=logins%2Fwork.yaml');

    expect(view.container.querySelector('[data-config-editor="logins/work.yaml"]')).not.toBeNull();
    await view.unmount();
  });

  it('lands a file with a held request on its Allow, in focus, and opens no editor over it', async () => {
    const view = await open('?file=logins%2Fside.yaml');

    expect(view.container.querySelector('[data-config-editor]')).toBeNull();
    const allow = view.container.querySelector('[data-config-confirm="logins/side.yaml"]');
    expect(allow).not.toBeNull();
    expect(document.activeElement).toBe(allow);
    await view.unmount();
  });

  it('opens nothing for a path the machine does not have, and nothing without the address', async () => {
    const other = await open('?file=logins%2Fnobody.yaml');
    expect(other.container.querySelector('[data-config-editor]')).toBeNull();
    await other.unmount();

    const none = await open('');
    expect(none.container.querySelector('[data-config-editor]')).toBeNull();
    await none.unmount();
  });
});
