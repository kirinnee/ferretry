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
function daemon(
  initial: string,
  options: {
    readonly unreadable?: boolean;
    readonly confirmFails?: boolean;
    readonly planFails?: boolean;
    readonly putFails?: boolean;
    /** Somebody else's change is already waiting in the file, so every save of it is held whole. */
    readonly waiting?: boolean;
  } = {},
) {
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
      if (options.putFails === true) return new Error('plugins.yaml changed while it was being written');
      const next = (init as { readonly body: { readonly text: string } }).body.text;
      if (/simple: off/u.test(next) || options.waiting === true) {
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
    if (route === 'GET /v1/plugins/simple')
      return options.planFails === true
        ? new Error('the machine is busy')
        : {
            goesOff: [
              { id: 'agenda', title: 'Agenda' },
              { id: 'voice', title: 'Voice' },
            ],
            stays: [{ id: 'conversation', title: 'Conversation' }],
          };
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
const dialogButton = (label: string): HTMLElement =>
  must(
    [...document.body.querySelectorAll<HTMLElement>('[role="dialog"] button')].find(b => b.textContent === label),
    label,
  );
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
    // The confirm names what goes off and what stays, and nothing is written until it is confirmed.
    const plan = the(document.body, '[data-simple-mode-plan]');
    expect(plan.textContent).toContain('2 running plugins go off at the next restart');
    expect(the(plan, '[data-goes-off="agenda"]').textContent).toBe('Agenda');
    expect(the(plan, '[data-stays="conversation"]').textContent).toBe('Conversation');
    expect(calls.some(call => call.route === 'PUT /v1/config/file')).toBe(false);
    await press(dialogButton('Turn on simple mode'));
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
    // A written switch says a restart makes it real and how to do it.
    expect(the(view.container, '[data-simple-mode-restart]').textContent).toContain('fy daemon restart');
    await view.unmount();
  });

  it('cancelling the confirm writes nothing; a plan that cannot be read is said in words', async () => {
    const { client, calls } = daemon('plugins: {}\n');
    const view = await mount(createElement(SimpleSettings, { client }));
    await settle();
    await press(the(view.container, '[role="switch"]'));
    await press(dialogButton('Cancel'));
    expect(document.body.querySelector('[data-simple-mode-plan]')).toBeNull();
    expect(calls.some(call => call.route === 'PUT /v1/config/file')).toBe(false);
    await press(the(view.container, '[role="switch"]'));
    await press(dialogButton('Turn on simple mode'));
    await view.unmount();
    const blind = daemon('plugins: {}\n', { planFails: true });
    const second = await mount(createElement(SimpleSettings, { client: blind.client }));
    await settle();
    await press(the(second.container, '[role="switch"]'));
    expect(the(second.container, '[role="alert"]').textContent).toContain('the machine is busy');
    expect(blind.calls.some(call => call.route === 'PUT /v1/config/file')).toBe(false);
    await second.unmount();
  });

  it('turning it ON while another change waits is held too: no "restart" panel, the held panel says so', async () => {
    const { client } = daemon('plugins:\n  voice: off\n', { waiting: true });
    const view = await mount(createElement(SimpleSettings, { client }));
    await settle();
    await press(the(view.container, '[role="switch"]'));
    await press(dialogButton('Turn on simple mode'));
    expect(the(view.container, '[data-simple-mode-held]').textContent).toContain('Your change waits with it');
    expect(view.container.querySelector('[data-simple-mode-restart]')).toBeNull();
    expect(the(view.container, '[role="switch"]').getAttribute('aria-checked')).toBe('false');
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
    expect(view.container.querySelector('[data-simple-mode-restart]')).not.toBeNull();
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
    await press(dialogButton('Turn on simple mode'));
    expect(the(second.container, '[role="alert"]').textContent).toContain('cannot be read as it is');
    expect(broken.calls.some(call => call.route === 'PUT /v1/config/file')).toBe(false);
    await second.unmount();
  });

  it('says so when the write itself is refused, and leaves the switch where it was', async () => {
    const { client } = daemon('plugins: {}\n', { putFails: true });
    const view = await mount(createElement(SimpleSettings, { client }));
    await settle();
    await press(the(view.container, '[role="switch"]'));
    await press(dialogButton('Turn on simple mode'));
    expect(the(view.container, '[role="alert"]').textContent).toContain('changed while it was being written');
    expect(the(view.container, '[role="switch"]').getAttribute('aria-checked')).toBe('false');
    expect(view.container.querySelector('[data-simple-mode-restart]')).toBeNull();
    await view.unmount();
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
        restart: true,
        onToggle: () => undefined,
        onConfirm: () => undefined,
      }),
    );
    expect(plain.container.textContent).toContain('a; b');
    await plain.unmount();
    for (const [goesOff, words] of [
      [[{ id: 'a', title: 'A' }], '1 running plugin go off'],
      [[], 'No running plugin goes off.'],
    ] as const) {
      const confirmView = await mount(
        createElement(SimpleSettingsView, {
          on: false,
          busy: false,
          restart: true,
          plan: { goesOff, stays: [{ id: 'c', title: 'C' }] },
          onToggle: () => undefined,
          onConfirm: () => undefined,
        }),
      );
      expect(the(document.body, '[data-simple-mode-plan]').textContent).toContain(words);
      expect(the(confirmView.container, '[data-simple-mode-restart]').textContent).toContain('fy daemon restart');
      await interact(async () => dialogButton('Cancel').click());
      await interact(async () => dialogButton('Turn on simple mode').click());
      await confirmView.unmount();
    }
  });
});
