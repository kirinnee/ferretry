/**
 * THE ESCAPE IN THE SHELL'S REAL PLACE: a device view is drawn under `WithoutShell`, where the shell's own list of
 * paired machines answers nothing. The view must read the list Connections holds, or no machine ever gets its button.
 */
import { afterEach, expect, test } from 'bun:test';
import { deviceViewHarness, interact, type Mounted, mount } from '@ferretry/app/testing';
import { carrierEscapeView } from '../../../app/features/carrier/carrier-escape.tsx';
import { WayShutBook } from '../../../app/features/carrier/way-shut-book.ts';
import { CarrierPreferenceStore } from '../../../app/lib/carrier-preference.ts';
import type { ConnectionHealthState } from '../../../app/lib/connection-health.ts';

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const DAEMON = 'fy_daemon_a';
const reconnecting: ConnectionHealthState = {
  kind: 'reconnecting',
  since: 0,
  attempt: 0,
  nextAttemptAt: null,
  failures: [],
  cause: 'unknown',
  stalled: false,
};

// The words hold whichever the outage is: the machine off or asleep, or this device's network blocking the tunnel.
for (const cause of ['unknown', 'daemon-unreachable', 'relay-unreachable'] as const)
  test(`a device view under WithoutShell offers the escape for a machine in an outage (${cause}), and the button goes to Relay`, async () => {
    // One object: a store whose snapshot is a new object on every read loops forever.
    const outage: ConnectionHealthState = { ...reconnecting, cause };
    const harness = deviceViewHarness({ plugin: 'connections', fragments: [] });
    harness.setPaired([DAEMON]);
    let stored: string | null = JSON.stringify({ [DAEMON]: 'tunnel' });
    const preferences = new CarrierPreferenceStore({
      getItem: () => stored,
      setItem: (_key, value) => {
        stored = value;
      },
    });
    // The document-local list Connections holds (`connect.daemons`): one stable snapshot with the machine paired.
    const held = {
      daemons: [
        {
          daemon: DAEMON,
          machine: 'a-host',
          deviceId: 'd',
          address: 'https://daemon.test',
          carriers: [],
          pairedAt: 1,
          lastSelectedAt: 1,
        },
      ],
      selected: DAEMON,
    };
    const daemons = { snapshot: () => held, subscribe: () => () => undefined };
    const { Harness } = harness;
    const wayShut = new WayShutBook({
      preferences,
      health: { state: () => outage, subscribe: () => () => undefined, retryNow: () => undefined },
      daemons: daemons as never,
    });
    const Escape = carrierEscapeView(() => ({ preferences, wayShut, daemons: daemons as never }));
    view = await mount(
      <Harness>
        <Escape />
      </Harness>,
    );
    const button = view.container.querySelector('[data-carrier-escape-action]');
    // "Tunnel only" is the one choice with its own words and its own way back: the one press goes to Relay.
    expect(button?.textContent).toBe('Back to Relay');
    // What this device can truly say: no answer over that way, and the machine may be on. Never "is shut", never "offline".
    expect(view.container.textContent).toContain(
      'This device can’t reach a-host over “Tunnel only”. a-host may be on: try another way.',
    );
    expect(view.container.textContent).not.toContain('shut');
    expect(view.container.textContent).not.toContain('offline');
    expect(preferences.preference(DAEMON)).toBe('tunnel');
    await interact(() =>
      button?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })),
    );
    expect(preferences.preference(DAEMON)).toBe('relay');
  });
