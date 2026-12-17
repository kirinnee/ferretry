/**
 * Settings › General › Simple mode, drawn over a scripted daemon: the switch reads `plugins.yaml`, turning it on writes
 * the one key at once, turning it off is held for the owner (the tab offers Confirm), and a refusal is said in words.
 */
import { describe, expect, it } from 'bun:test';
import { interact, mount, must } from '@ferretry/app/testing';
import { createElement } from 'react';
import { SimpleSettings, SimpleSettingsView } from '../../../app/simple-settings.tsx';
import { recordingClient } from '../../support/app-client.ts';

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 30; turn += 1) await Promise.resolve();
  });
};

/** A daemon that keeps `plugins.yaml` the way the real one does: turning simple mode off waits for the owner. */
function daemon(initial: string, options: { readonly unreadable?: boolean; readonly confirmFails?: boolean } = {}) {
  let text = initial;
  let held: string | undefined;
  const etag = () => `e${String(text.length)}${held === undefined ? '' : 'h'}`;
  return recordingClient((route, init) => {
    if (route === 'GET /v1/config/file')
      return {
        path: 'plugins.yaml',
        exists: true,
        text: options.unreadable === true ? 'plugins: [x\n' : text,
        etag: etag(),
      };
    if (route === 'GET /v1/config/status')
      return {
        directory: '/h/config',
        files: [],
        issues: [],
        pending:
          held === undefined
            ? []
            : [{ path: 'plugins.yaml', etag: 'hold1', changes: ['turns simple mode off (every plugin starts again)'] }],
      };
    if (route === 'PUT /v1/config/file') {
      const next = (init as { readonly body: { readonly text: string } }).body.text;
      if (/simple: off/u.test(next)) {
        held = next;
        return {
          path: 'plugins.yaml',
          etag: 'hold1',
          outcome: 'pending',
          pending: { path: 'plugins.yaml', etag: 'hold1', changes: ['x'] },
        };
      }
      text = next;
      return { path: 'plugins.yaml', etag: 'e9', outcome: 'applied' };
    }
    if (route === 'POST /v1/config/confirm') {
      if (options.confirmFails === true) return { path: 'plugins.yaml', confirmed: false };
      text = held ?? text;
      held = undefined;
      return { path: 'plugins.yaml', confirmed: true };
    }
    return new Error(`no route ${route}`);
  });
}

const the = (container: HTMLElement, selector: string) =>
  must(container.querySelector<HTMLElement>(selector), selector);
const press = async (element: HTMLElement): Promise<void> => {
  await interact(async () => element.click());
  await settle();
};

describe('Settings › General › Simple mode', () => {
  it('reads the file: off shows the switch off, and turning it on writes the one key at once', async () => {
    const { client, calls } = daemon('# mine\nplugins:\n  voice: off\n');
    const view = await mount(createElement(SimpleSettings, { client }));
    await settle();
    expect(the(view.container, '[role="switch"]').getAttribute('aria-checked')).toBe('false');
    expect(view.container.textContent).toContain('Off: every plugin you have on runs.');
    await press(the(view.container, '[role="switch"]'));
    const put = must(
      calls.find(call => call.route === 'PUT /v1/config/file'),
      'the write',
    );
    const body = put.init?.body as { path: string; text: string };
    expect(body.path).toBe('plugins.yaml');
    expect(body.text).toContain('# mine');
    expect(body.text).toContain('simple: on');
    expect(the(view.container, '[role="switch"]').getAttribute('aria-checked')).toBe('true');
    expect(view.container.textContent).toContain('only the core and the chat set run');
    await view.unmount();
  });

  it('turning it off is held: the tab says so and Confirm applies it', async () => {
    const { client, calls } = daemon('simple: on\n');
    const view = await mount(createElement(SimpleSettings, { client }));
    await settle();
    await press(the(view.container, '[role="switch"]'));
    expect(the(view.container, '[data-simple-mode-held]').textContent).toContain('turns simple mode off');
    expect(the(view.container, '[role="switch"]').getAttribute('aria-checked')).toBe('true');
    await press(the(view.container, '[data-simple-mode-held] button'));
    expect(calls.some(call => call.route === 'POST /v1/config/confirm')).toBe(true);
    expect(view.container.querySelector('[data-simple-mode-held]')).toBeNull();
    expect(the(view.container, '[role="switch"]').getAttribute('aria-checked')).toBe('false');
    await view.unmount();
  });

  it('says why when a held edit could not be confirmed, and when the file cannot be read', async () => {
    const stuck = daemon('simple: on\n', { confirmFails: true });
    const view = await mount(createElement(SimpleSettings, { client: stuck.client }));
    await settle();
    await press(the(view.container, '[role="switch"]'));
    await press(the(view.container, '[data-simple-mode-held] button'));
    expect(the(view.container, '[role="alert"]').textContent).toContain('no longer the one waiting');
    await view.unmount();
    const broken = daemon('plugins: {}\n', { unreadable: true });
    const second = await mount(createElement(SimpleSettings, { client: broken.client }));
    await settle();
    await press(the(second.container, '[role="switch"]'));
    expect(the(second.container, '[role="alert"]').textContent).toContain('cannot be read as it is');
    expect(broken.calls.some(call => call.route === 'PUT /v1/config/file')).toBe(false);
    await second.unmount();
  });

  it('says the refusal when the machine cannot be read at all, and draws every state from plain values', async () => {
    const refused = recordingClient(() => new Error('the machine is locked'));
    const view = await mount(createElement(SimpleSettings, { client: refused.client }));
    await settle();
    expect(the(view.container, '[role="alert"]').textContent).toContain('locked');
    await view.unmount();
    const plain = await mount(
      createElement(SimpleSettingsView, {
        on: true,
        busy: false,
        problem: 'nope',
        held: ['a', 'b'],
        onToggle: () => undefined,
        onConfirm: () => undefined,
      }),
    );
    expect(plain.container.textContent).toContain('a; b');
    await plain.unmount();
  });
});
