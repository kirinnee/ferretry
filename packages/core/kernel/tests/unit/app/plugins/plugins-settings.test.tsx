/**
 * Settings › Plugins over a scripted daemon: the rows read what the machine runs, a press sends the switch, a switch that
 * takes others asks first, a held one says it waits for the owner, and a restart is followed from "Restart now" to "Applied".
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { installManualClock, interact, type ManualClock, mount, must, WithViewPlace } from '@ferretry/app/testing';
import { DaemonCallError } from '@ferretry/app';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PluginsSettings, PluginsSettingsView } from '../../../../app/plugins/plugins-settings.tsx';
import { FRESH, type SwitchState } from '../../../../app/plugins/lib/switch.ts';
import { recordingClient, Refusal } from '../../../support/app-client.ts';

const settle = async (turns = 40): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < turns; turn += 1) await Promise.resolve();
  });
};
/** The page's clock, moved by hand: a test that follows a restart installs it before it mounts (see `later`). */
let clock: ManualClock | null = null;
afterEach(() => {
  clock?.restore();
  clock = null;
});
/** `ms` of the page's time passing, in steps of the poll (5 ms), each followed by the turns its answer needs. */
const later = async (ms: number): Promise<void> => {
  const held = clock;
  if (held === null) throw new Error('install the manual clock before the view mounts');
  for (let passed = 0; passed < ms; passed += 5) {
    await interact(async () => held.advance(5));
    await settle();
  }
};

const inventory = (on: Record<string, boolean>) => ({
  protocol: 1,
  plugins: Object.entries(on).map(([id, state]) => ({ id, on: state, contract: 'h' })),
});

const applied = (to: 'on' | 'off', ids: string[], restartNeeded = true) => ({
  outcome: 'applied',
  to,
  ids,
  shown: ids,
  restartNeeded,
  etag: 'e1',
});

const switchFor = (container: HTMLElement, id: string): HTMLButtonElement =>
  must(container.querySelector<HTMLButtonElement>(`[data-plugin="${id}"] [role="switch"]`), `the switch of ${id}`);
const press = async (button: Element | null | undefined): Promise<void> => {
  await interact(async () => {
    (must(button, 'a button') as HTMLButtonElement).click();
  });
  await settle();
};
const buttonNamed = (container: HTMLElement, name: string): HTMLButtonElement =>
  must(
    [...container.querySelectorAll('button')].find(button => button.textContent?.trim() === name),
    `the button "${name}"`,
  );

let machine = 0;
/** Each test is its own machine: the page's state is kept per machine, outside the screen. */
const place = (daemon: string) => ({
  daemon,
  machine: daemon,
  online: true,
  authority: () => ({ kind: 'open' as const }),
  authorityOf: () => ({ kind: 'open' as const }),
  press: async <T,>(act: () => Promise<T>) => await act(),
});
const screen = (
  client: Parameters<typeof PluginsSettings>[0]['client'],
  extra: { pollMs?: number; slowAfterMs?: number } = {},
  daemon = `machine-${String(++machine)}`,
) => (
  <WithViewPlace place={place(daemon)}>
    <PluginsSettings client={client} {...extra} />
  </WithViewPlace>
);

describe('the view', () => {
  const rows = [
    {
      id: 'streaming',
      title: 'Live replies',
      purpose: 'Replies appear as they are written.',
      core: false,
      on: true,
      neededBy: [],
    },
    { id: 'voice', title: 'Voice', purpose: undefined, core: false, on: false, neededBy: ['Speaker'] },
    { id: 'old', title: 'Old', purpose: undefined, core: false, on: undefined, neededBy: [] },
    { id: 'kernel', title: 'Kernel', purpose: 'Starts everything.', core: true, on: true, neededBy: [] },
  ];
  const noop = () => undefined;
  const draw = (state: SwitchState, extra: Record<string, unknown> = {}) =>
    renderToStaticMarkup(
      createElement(PluginsSettingsView, {
        rows,
        state,
        onSwitch: noop,
        onConfirm: noop,
        onCancel: noop,
        onRestart: noop,
        onDismiss: noop,
        ...extra,
      }),
    );

  it('draws a switch labelled by the title, "needed by", and no switch for a core plugin', () => {
    const markup = draw(FRESH);
    expect(markup).toContain('Live replies');
    expect(markup).toContain('Replies appear as they are written.');
    expect(markup).toContain('Needed by: Speaker');
    expect(markup).toContain('Built in');
    expect(markup).toContain('Required');
    expect(markup).toContain('This machine does not report it.');
    expect(markup.match(/role="switch"/gu)).toHaveLength(2);
    expect(markup).not.toContain('data-plugins-banner');
  });

  it('says what a held switch waits for, and how long a restart has taken', () => {
    const held = draw(
      { ...FRESH, held: [{ plugin: 'voice', to: 'on', changes: ['turns voice on'] }] },
      { problem: 'It failed.' },
    );
    expect(held).toContain('Voice: Waiting for the owner to confirm.');
    expect(held).toContain('Nothing changes until they do.');
    expect(held).toContain('turns voice on');
    expect(held).toContain('It failed.');
    const restarting = { waiting: { streaming: 'off' as const }, held: [], phase: 'restarting' as const };
    expect(draw(restarting)).toContain('This page checks by itself');
    expect(draw(restarting, { slow: true })).toContain('taking longer than usual');
    expect(draw(restarting, { slow: true })).toContain('fy daemon restart');
    // No switch can be pressed while the machine restarts.
    // `disabled=""` is the attribute; the class `disabled:cursor-not-allowed` is on every switch and proves nothing.
    expect(draw(restarting).match(/<button[^>]*role="switch"[^>]*disabled=""/gu)).toHaveLength(2);
    expect(draw(FRESH).match(/<button[^>]*role="switch"[^>]*disabled=""/gu)).toBeNull();
    // An open confirm is not shown while the machine restarts, so its button cannot send a switch.
    const confirm = { plugin: 'voice', to: 'off' as const, sentence: 'x', ids: ['streaming'] };
    expect(draw(FRESH, { confirm })).toContain('data-plugins-confirm');
    expect(draw(restarting, { confirm })).not.toContain('data-plugins-confirm');
    expect(draw({ ...FRESH, phase: 'applied' })).toContain('Applied');
  });
});

describe('Settings › General › Plugins', () => {
  it('reads what the machine runs and turns a plugin off, then asks for a restart', async () => {
    const { client, calls } = recordingClient(route => {
      if (route === 'GET /v1/plugins') return inventory({ streaming: true });
      if (route === 'POST /v1/plugins/switch') return applied('off', ['streaming']);
      return new Error(`no route ${route}`);
    });
    const view = await mount(screen(client));
    await settle();
    expect(switchFor(view.container, 'streaming').getAttribute('aria-checked')).toBe('true');
    await press(switchFor(view.container, 'streaming'));
    expect(calls.find(call => call.route === 'POST /v1/plugins/switch')?.init?.body).toEqual({
      id: 'streaming',
      to: 'off',
    });
    expect(view.container.querySelector('[data-plugins-banner="restart"]')?.textContent).toContain('Restart to apply');
    expect(view.container.textContent).toContain('Stops: streaming.');
    expect(switchFor(view.container, 'streaming').getAttribute('aria-checked')).toBe('false');
    expect(view.container.textContent).toContain('On now. Turns off after the restart.');
    view.unmount();
  });

  it('asks before taking others along, then re-sends with the flag; Cancel sends nothing', async () => {
    const sent: unknown[] = [];
    const { client } = recordingClient((route, init) => {
      if (route === 'GET /v1/plugins') return inventory({ voice: true, speaker: true });
      if (route === 'POST /v1/plugins/switch') {
        sent.push(init?.body);
        const body = init?.body as { withDependents?: boolean };
        return body.withDependents === true
          ? applied('off', ['voice', 'speaker'])
          : new Refusal(409, 'plugin_needed_by', 'voice is needed by speaker; turning it off stops them too', {
              error: 'voice is needed by speaker; turning it off stops them too',
              code: 'plugin_needed_by',
              ids: ['speaker'],
            });
      }
      return new Error(`no route ${route}`);
    });
    const view = await mount(screen(client));
    await settle();
    await press(switchFor(view.container, 'voice'));
    expect(view.container.querySelector('[data-plugins-confirm]')?.textContent).toContain(
      'Turn off voice and speaker?',
    );
    await press(buttonNamed(view.container, 'Cancel'));
    expect(view.container.querySelector('[data-plugins-confirm]')).toBeNull();
    expect(sent).toHaveLength(1);
    await press(switchFor(view.container, 'voice'));
    await press(buttonNamed(view.container, 'Turn off voice and speaker'));
    expect(sent.at(-1)).toEqual({ id: 'voice', to: 'off', withDependents: true });
    expect(view.container.querySelector('[data-plugins-banner="restart"]')?.textContent).toContain(
      'Stops: voice and speaker.',
    );
    view.unmount();
  });

  it('keeps "Restarting…" and keeps asking when the restart call dies on the carrier', async () => {
    let restarted = false;
    const { client } = recordingClient(route => {
      if (route === 'GET /v1/plugins') return inventory({ streaming: !restarted });
      if (route === 'POST /v1/plugins/switch') return applied('off', ['streaming']);
      if (route === 'POST /v1/daemon/restart') {
        restarted = true;
        // The machine stopped before its answer arrived: the carrier died, the daemon never said no.
        return new DaemonCallError(0, 'carrier_outage', 'The connection dropped.', undefined, true);
      }
      return new Error(`no route ${route}`);
    });
    clock = installManualClock();
    const view = await mount(screen(client, { pollMs: 5 }));
    await settle();
    await press(switchFor(view.container, 'streaming'));
    await press(buttonNamed(view.container, 'Restart now'));
    expect(view.container.querySelector('[role="alert"]')).toBeNull();
    await later(60);
    await settle();
    expect(view.container.querySelector('[data-plugins-banner="applied"]')?.textContent).toContain('Applied');
    view.unmount();
  });

  it('names the same plugins in the list, the question, the body and the button (the real confirm)', async () => {
    const { client } = recordingClient((route, init) => {
      if (route === 'GET /v1/plugins') return inventory({ voice: true, speaker: true });
      if (route === 'POST /v1/plugins/switch') {
        const body = init?.body as { withDependents?: boolean };
        return body.withDependents === true
          ? applied('off', ['voice', 'speaker'])
          : new Refusal(
              409,
              'plugin_needed_by',
              'Voice is needed by Speaker lock and Speaker; turning it off stops them too',
              {
                error: 'Voice is needed by Speaker lock and Speaker; turning it off stops them too',
                code: 'plugin_needed_by',
                ids: ['speaker'],
              },
            );
      }
      return new Error(`no route ${route}`);
    });
    const view = await mount(screen(client));
    await settle();
    await press(switchFor(view.container, 'voice'));
    const confirm = view.container.querySelector('[data-plugins-confirm]')?.textContent ?? '';
    // The machine's own sentence names another table of titles; the page does not repeat it.
    expect(confirm).not.toContain('Speaker lock');
    expect(confirm).toContain('Turn off voice and speaker?');
    expect(confirm).toContain('voice is needed by speaker. Turning it off turns speaker off too.');
    expect(confirm).toContain('Turn off voice and speaker');
    view.unmount();
  });

  it('says plainly when a switch waits for the owner, and shows a refusal as it is', async () => {
    let next: unknown;
    const { client } = recordingClient(route => {
      if (route === 'GET /v1/plugins') return inventory({ streaming: false });
      if (route === 'POST /v1/plugins/switch') return next;
      return new Error(`no route ${route}`);
    });
    const view = await mount(screen(client));
    await settle();
    next = { ...applied('on', ['streaming'], false), outcome: 'pending', changes: ['turns streaming on'] };
    await press(switchFor(view.container, 'streaming'));
    expect(view.container.querySelector('[data-plugins-held="streaming"]')?.textContent).toContain(
      'Waiting for the owner to confirm',
    );
    expect(view.container.querySelector('[data-plugins-held="streaming"]')?.textContent).toContain(
      'turns streaming on',
    );
    expect(view.container.querySelector('[data-plugins-banner]')).toBeNull();
    next = new Refusal(400, 'core_plugin', 'Kernel is a core piece; core pieces cannot be turned on or off');
    await press(switchFor(view.container, 'streaming'));
    expect(view.container.querySelector('[role="alert"]')?.textContent).toContain('core piece');
    view.unmount();
  });

  it('follows a restart from "Restart now" to "Applied" by itself', async () => {
    let restarted = false;
    let reads = 0;
    const { client, calls } = recordingClient(route => {
      if (route === 'GET /v1/plugins') {
        reads += 1;
        if (!restarted) return inventory({ streaming: true });
        // Down for a moment, back on the old set once, then on the new one.
        if (reads % 3 === 0) return new Error('This machine did not answer.');
        return inventory({ streaming: reads <= 6 });
      }
      if (route === 'POST /v1/plugins/switch') return applied('off', ['streaming']);
      if (route === 'POST /v1/daemon/restart') {
        restarted = true;
        reads = 0;
        return { restarting: true };
      }
      return new Error(`no route ${route}`);
    });
    const machineId = 'restart-machine';
    clock = installManualClock();
    const view = await mount(screen(client, { pollMs: 5, slowAfterMs: 1 }, machineId));
    await settle();
    await press(switchFor(view.container, 'streaming'));
    await press(buttonNamed(view.container, 'Restart now'));
    expect(calls.some(call => call.route === 'POST /v1/daemon/restart')).toBe(true);
    expect(view.container.textContent).toContain('Restarting…');
    await later(80);
    await settle();
    expect(view.container.querySelector('[data-plugins-banner="applied"]')?.textContent).toContain('Applied');
    expect(switchFor(view.container, 'streaming').getAttribute('aria-checked')).toBe('false');
    await press(buttonNamed(view.container, 'Done'));
    expect(view.container.querySelector('[data-plugins-banner]')).toBeNull();
    view.unmount();
  });

  it('keeps asking while the machine is down, and says when it takes long', async () => {
    let restarted = false;
    const { client } = recordingClient(route => {
      if (route === 'GET /v1/plugins') return restarted ? new Error('down') : inventory({ streaming: true });
      if (route === 'POST /v1/plugins/switch') return applied('off', ['streaming']);
      if (route === 'POST /v1/daemon/restart') {
        restarted = true;
        return { restarting: true };
      }
      return new Error(`no route ${route}`);
    });
    clock = installManualClock();
    const view = await mount(screen(client, { pollMs: 5, slowAfterMs: 20 }));
    await settle();
    await press(switchFor(view.container, 'streaming'));
    await press(buttonNamed(view.container, 'Restart now'));
    await later(80);
    expect(view.container.textContent).toContain('Restarting…');
    expect(view.container.textContent).toContain('taking longer than usual');
    view.unmount();
  });

  it('says how to restart by hand when the restart is refused', async () => {
    let refusal: Error = new Refusal(
      409,
      'daemon_restart_unavailable',
      'This daemon could not start its own restart. Restart it by hand with `fy daemon restart`.',
    );
    const { client } = recordingClient(route => {
      if (route === 'GET /v1/plugins') return inventory({ streaming: true });
      if (route === 'POST /v1/plugins/switch') return applied('off', ['streaming']);
      if (route === 'POST /v1/daemon/restart') return refusal;
      return new Error(`no route ${route}`);
    });
    const view = await mount(screen(client));
    await settle();
    await press(switchFor(view.container, 'streaming'));
    await press(buttonNamed(view.container, 'Restart now'));
    expect(view.container.querySelector('[data-plugins-banner="restart"] [role="alert"]')?.textContent).toContain(
      'Restart it by hand with `fy daemon restart`.',
    );
    refusal = new Refusal(0, 'plugin_paused', 'Updates is paused on this daemon (off).');
    await press(buttonNamed(view.container, 'Restart now'));
    expect(view.container.querySelector('[data-plugins-banner="restart"] [role="alert"]')?.textContent).toBe(
      'Restart it on the machine: fy daemon restart',
    );
    view.unmount();
  });

  it('says so when the machine cannot be read', async () => {
    const { client } = recordingClient(() => new Error('The connection dropped.'));
    const view = await mount(screen(client));
    await settle();
    expect(view.container.textContent).toContain('The connection dropped.');
    view.unmount();
  });
});
