/**
 * Settings › Plugins over a scripted daemon: the rows read what the machine runs, a press sends the switch, a switch that
 * takes others asks first, a held one shows all that waits with a Confirm, what is decided elsewhere is followed, and a restart
 * is followed from "Restart now" to "Applied".
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { installManualClock, interact, type ManualClock, mount, must, WithViewPlace } from '@ferretry/app/testing';
import { DaemonCallError } from '@ferretry/app';
import { ConfigChanged } from '../../../../contract/index.ts';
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
        onConfirmHeld: noop,
        onConfirm: noop,
        onCancel: noop,
        onRestart: noop,
        onDismiss: noop,
        ...extra,
      }),
    );

  it('a state line stands close under a name that has no line of its own, and as before under one that has', () => {
    const markup = draw(FRESH);
    const noteOf = (words: string): string =>
      markup.match(new RegExp(`<p class="([^"]*)"[^>]*data-plugin-note=""[^>]*>${words}`, 'u'))?.[1] ?? '';
    expect(noteOf('Off'), 'Voice has no purpose line').toContain('-mt-3');
    expect(noteOf('This machine does not report it'), 'Old has none either').toContain('-mt-3');
  });

  it('draws a switch labelled by the title, "needed by", and no switch for a core plugin', () => {
    const markup = draw(FRESH);
    expect(markup).toContain('Live replies');
    expect(markup).toContain('Replies appear as they are written.');
    expect(markup).toContain('Needed by: Speaker');
    // The parts that cannot be turned off are a folded group of their own: no switch, no "Required" word, no dead grey control.
    expect(markup).toContain('data-plugins-always-on');
    expect(markup).toContain('Always on');
    expect(markup).not.toContain('Required');
    expect(markup).not.toContain('Built in');
    expect(markup).toContain('This machine does not report it.');
    expect(markup.match(/role="switch"/gu)).toHaveLength(2);
    expect(markup).not.toContain('data-plugins-banner');
  });

  it('draws a sign at the start of every row: the icon of the part, or its initials, hidden from a screen reader', () => {
    const markup = draw(FRESH);
    expect(markup.match(/data-plugin-sign="icon"/gu)).toHaveLength(2);
    expect(markup.match(/data-plugin-sign="initials"/gu)).toHaveLength(2);
    // The words under a name start under the name, not under the tile (32 px and the 8 px gap beside it).
    expect(markup).toContain('pl-[calc(var(--pad-panel)+2.5rem)]');
    expect(markup).toContain('>K<');
    expect(markup).toContain('>O<');
  });

  it('says the state under the name only when it is not the ordinary one: Off, Stopped with its reason, Screen not shown', () => {
    const facts = new Map([
      [
        'streaming',
        { id: 'streaming', version: '5', added: false, state: 'running' as const, sourceWords: '', hooksUnshown: [] },
      ],
      [
        'voice',
        {
          id: 'voice',
          version: '5',
          added: false,
          state: 'stopped' as const,
          reason: 'its folder is unreadable',
          sourceWords: '',
          hooksUnshown: [],
        },
      ],
    ]);
    const markup = draw(FRESH, { facts });
    // Voice is off and nothing is on its way: "Off"; Live replies is on and running: nothing is said.
    expect(markup).toContain('Off');
    const live = markup.slice(markup.indexOf('data-plugin="streaming"'), markup.indexOf('data-plugin="voice"'));
    expect(live).not.toContain('data-plugin-note');
    const stopped = draw(FRESH, {
      rows: rows.map(row => (row.id === 'voice' ? { ...row, on: true } : row)),
      facts,
    });
    expect(stopped).toContain('Stopped: its folder is unreadable');
    const screen = draw(FRESH, {
      facts: new Map([
        [
          'streaming',
          {
            id: 'streaming',
            version: '5',
            added: false,
            state: 'running' as const,
            screenProblem: 'update the app',
            sourceWords: '',
            hooksUnshown: [],
          },
        ],
      ]),
    });
    expect(screen).toContain('Screen not shown: update the app');
  });

  it('draws what Plugin Host puts in its two slots: the notice above the groups, "Added by you" between the switches and Always on', () => {
    const markup = draw(FRESH, {
      notice: createElement('p', { 'data-test': 'notice' }, 'the list was not trusted'),
      more: createElement('section', { 'data-test': 'more' }, 'Added by you'),
    });
    const at = (needle: string) => markup.indexOf(needle);
    expect(at('data-test="notice"')).toBeGreaterThan(-1);
    expect(at('data-test="notice"')).toBeLessThan(at('data-plugin="streaming"'));
    expect(at('data-plugin="streaming"')).toBeLessThan(at('data-test="more"'));
    expect(at('data-test="more"')).toBeLessThan(at('data-plugins-always-on'));
    // With Plugin Host off the slots draw nothing: the page is the switches and Always on, nothing empty between.
    const alone = draw(FRESH);
    expect(alone).not.toContain('data-test');
  });

  it('says what a held switch waits for, and how long a restart has taken', () => {
    const held = draw(
      { ...FRESH, held: { etag: 'e1', changes: ['turns voice on'], madeBy: 'Made by your own save.' } },
      { problem: 'It failed.' },
    );
    expect(held).toContain('Waiting for your confirmation');
    expect(held).toContain('None of this is in effect yet. Confirm puts all of it into effect:');
    expect(held).toContain('turns voice on');
    expect(held).toContain('Made by your own save.');
    expect(held).toContain('data-config-confirm="plugins.yaml"');
    expect(held).toContain('It failed.');
    // Without the etag of what waits there is nothing a yes could name.
    expect(draw({ ...FRESH, held: { etag: undefined, changes: ['turns voice on'] } })).not.toContain(
      'data-config-confirm',
    );
    const restarting = { waiting: { streaming: 'off' as const }, phase: 'restarting' as const };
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

  /** A machine whose `plugins.yaml` is `text` in effect, with what waits in it. */
  const fileMachine = (start: { on: Record<string, boolean>; text: string }) => {
    const machine = {
      on: start.on,
      text: start.text,
      waits: undefined as { etag: string; changes: string[]; madeByLine: string; text: string } | undefined,
      onSwitch: undefined as unknown,
      confirmed: [] as unknown[],
    };
    const scripted = recordingClient((route, init) => {
      if (route === 'GET /v1/plugins') return inventory(machine.on);
      if (route === 'GET /v1/config/status')
        return {
          directory: '/home/x/config',
          files: [],
          issues: [],
          pending: machine.waits === undefined ? [] : [{ path: 'plugins.yaml', ...machine.waits }],
        };
      if (route === 'GET /v1/config/file')
        return { path: 'plugins.yaml', exists: true, text: machine.waits?.text ?? machine.text, etag: 'now' };
      if (route === 'POST /v1/plugins/switch') return machine.onSwitch;
      if (route === 'POST /v1/daemon/restart') return { restarting: true };
      if (route === 'POST /v1/config/confirm') {
        machine.confirmed.push(init?.body);
        machine.text = machine.waits?.text ?? machine.text;
        machine.waits = undefined;
        return { path: 'plugins.yaml', confirmed: true };
      }
      return new Error(`no route ${route}`);
    });
    const changed = async (): Promise<void> => {
      await interact(async () =>
        scripted.emit(ConfigChanged, { plugin: 'kernel', path: 'plugins.yaml', state: 'valid', etag: 'now' }),
      );
      await settle();
    };
    return { machine, changed, ...scripted };
  };
  const waiting = {
    etag: 'e9',
    changes: ['turns work on (Board, Agenda and Topics start)', 'turns voice on'],
    madeByLine: 'Made by your own save, together with an earlier change whose maker is not known.',
    text: 'work: on\nplugins:\n  voice: on\n',
  };

  it('a held press shows ALL that waits and who made it; Confirm names that etag and the restart is offered', async () => {
    const { machine, client } = fileMachine({
      on: { board: false, agenda: false, voice: false },
      text: 'plugins:\n  voice: off\n',
    });
    const view = await mount(screen(client));
    await settle();
    expect(view.container.querySelector('[data-plugins-held]')).toBeNull();
    machine.waits = waiting;
    machine.onSwitch = {
      ...applied('on', ['board'], false),
      outcome: 'pending',
      etag: 'e9',
      changes: waiting.changes,
    };
    await press(switchFor(view.container, 'board'));
    const held = view.container.querySelector('[data-plugins-held]');
    for (const change of waiting.changes) expect(held?.textContent).toContain(change);
    expect(held?.textContent).toContain('together with an earlier change whose maker is not known');
    expect(view.container.querySelector('[data-plugins-banner]')).toBeNull();
    await press(buttonNamed(view.container, 'Confirm'));
    expect(machine.confirmed).toEqual([{ path: 'plugins.yaml', etag: 'e9' }]);
    expect(view.container.querySelector('[data-plugins-held]')).toBeNull();
    expect(view.container.querySelector('[data-plugins-banner="restart"]')?.textContent).toContain(
      'Starts: voice, board and agenda.',
    );
    view.unmount();
  });

  it('follows a yes given elsewhere: the waiting panel goes and the restart is offered, without a press here', async () => {
    const { machine, client, changed } = fileMachine({ on: { board: false, agenda: false }, text: '' });
    machine.waits = { ...waiting, text: 'work: on\n' };
    const view = await mount(screen(client));
    await settle();
    // Shown after a reload too: it is read from the machine, not remembered.
    expect(view.container.querySelector('[data-plugins-held]')?.textContent).toContain('turns work on');
    machine.text = 'work: on\n';
    machine.waits = undefined;
    await changed();
    expect(view.container.querySelector('[data-plugins-held]')).toBeNull();
    expect(view.container.querySelector('[data-plugins-banner="restart"]')?.textContent).toContain('Starts:');
    expect(switchFor(view.container, 'board').getAttribute('aria-checked')).toBe('true');
    // Refused elsewhere instead: nothing waits and nothing asks for a restart.
    machine.text = '';
    await changed();
    expect(view.container.querySelector('[data-plugins-banner]')).toBeNull();
    view.unmount();
  });

  it('says Applied when Board runs after the restart, though Voice, on in the file, failed to start', async () => {
    const { machine, client } = fileMachine({
      on: { board: false, voice: false },
      text: 'work: off\nplugins:\n  voice: on\n',
    });
    machine.onSwitch = applied('on', ['board']);
    clock = installManualClock();
    const view = await mount(screen(client, { pollMs: 5 }, 'voice-fails'));
    await settle();
    // What the press writes.
    machine.text = 'work: on\nplugins:\n  voice: on\n';
    await press(switchFor(view.container, 'board'));
    await press(buttonNamed(view.container, 'Restart now'));
    await later(20);
    expect(view.container.textContent).toContain('Restarting…');
    machine.on = { board: true, voice: false };
    await later(20);
    await settle();
    expect(view.container.querySelector('[data-plugins-banner="applied"]')?.textContent).toContain('Applied');
    view.unmount();
  });

  it('a Confirm that fails says why, beside the button, and what waits stays', async () => {
    const { machine, client } = fileMachine({ on: { board: false, agenda: false }, text: '' });
    machine.waits = waiting;
    const refusing = {
      ...client,
      call: async <Answer,>(route: string, init?: never): Promise<Answer> => {
        if (route === 'POST /v1/config/confirm')
          throw new Refusal(403, 'grant_step_up_required', 'It needs a passkey.');
        return await client.call<Answer>(route, init);
      },
    };
    const view = await mount(screen(refusing));
    await settle();
    await press(buttonNamed(view.container, 'Confirm'));
    expect(view.container.querySelector('[data-config-confirm-failed]')?.textContent).toContain('It needs a passkey.');
    expect(view.container.querySelector('[data-plugins-held]')?.textContent).toContain('turns voice on');
    view.unmount();
  });

  it('a passkey that was not given changed nothing, and says the way at the computer', async () => {
    const { machine, client } = fileMachine({ on: { board: false, agenda: false }, text: '' });
    machine.onSwitch = new Refusal(403, 'grant_step_up_required', 'putting this change into effect needs a passkey');
    const view = await mount(screen(client));
    await settle();
    await press(switchFor(view.container, 'board'));
    expect(view.container.querySelector('[role="alert"]')?.textContent).toContain('fy plugin on board');
    expect(switchFor(view.container, 'board').getAttribute('aria-checked')).toBe('false');
    expect(view.container.querySelector('[data-plugins-held]')).toBeNull();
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
    // This machine's file cannot be read by this device: the press's own answer is what is shown.
    expect(view.container.querySelector('[data-plugins-held]')?.textContent).toContain('Waiting for your confirmation');
    expect(view.container.querySelector('[data-plugins-held]')?.textContent).toContain('turns streaming on');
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
