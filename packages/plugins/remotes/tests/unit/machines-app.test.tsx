import { describe, expect, test } from 'bun:test';
import { interact, mount, must } from '@ferretry/app/testing';
import { PAIRING_SCREEN_SELECTOR } from '@ferretry/std/pairing-screen';
import { KeepConnected } from '../../app/keep-connected.tsx';
import { MachinesTab } from '../../app/machines-tab.tsx';
import app from '../../app/index.ts';
import manifest from '../../manifest.ts';
import { devicesView, linked, mint, NOW_MS, registered } from '../support/machines.ts';

/** Settings › Machines: list states, the one revoke ask, and the Add machine steps. */

type Call = { route: string; init?: { body?: unknown; params?: Record<string, string> } };

function fake(
  over: {
    devices?: ReturnType<typeof registered>[];
    live?: ReturnType<typeof linked>[];
    mintAs?: ReturnType<typeof mint>;
    failList?: boolean;
    failRevoke?: boolean;
    failRevokeCode?: boolean;
  } = {},
) {
  const calls: Call[] = [];
  let devices = over.devices ?? [];
  const client = {
    call: async <A,>(route: string, init?: Call['init']): Promise<A> => {
      calls.push({ route, ...(init === undefined ? {} : { init }) });
      if (over.failList === true && route.startsWith('GET')) throw new Error('The machine did not answer.');
      if (route === 'GET /v1/pair/devices') return devicesView(devices) as A;
      if (route === 'GET /v1/remotes') return { workers: over.live ?? [] } as A;
      if (route === 'POST /v1/pair/code') return (over.mintAs ?? mint()) as A;
      if (route === 'DELETE /v1/pair/devices/:deviceId' && over.failRevoke === true)
        throw new Error('The machine would not let go.');
      if (route === 'DELETE /v1/pair/code/:pairingId' && over.failRevokeCode === true)
        throw new Error('The code stayed.');
      if (route === 'DELETE /v1/pair/devices/:deviceId') devices = devices.filter(d => d.id !== init?.params?.deviceId);
      return {} as A;
    },
  };
  return { client, calls };
}

const text = (): string => document.body.textContent ?? '';
const button = (name: string): HTMLButtonElement =>
  must(
    (
      [
        ...(document.body.querySelector('[role="dialog"]') ?? document.body).querySelectorAll('button'),
      ] as HTMLButtonElement[]
    ).find(b => b.textContent === name || b.getAttribute('aria-label') === name),
    `a button ${name}`,
  );
const press = (name: string) => interact(() => button(name).click());
const settle = () => interact(() => new Promise(resolve => setTimeout(resolve, 0)));

describe('the Machines tab is this plugin’s own settings tab', () => {
  test('declared by the manifest and built by the app half, with no change to Access’s screens', () => {
    expect(manifest.ui?.settings?.map(tab => tab.id)).toEqual(['machines']);
    const built = (
      app as unknown as { build: (c: { manifest: unknown; client: unknown }) => { settings: Record<string, unknown> } }
    ).build({ manifest, client: fake().client });
    expect(Object.keys(built.settings)).toEqual(['machines']);
  });
});

describe('list states', () => {
  test('empty: says there are none and offers Add machine', async () => {
    const view = await mount(<MachinesTab client={fake().client} now={() => NOW_MS} />);
    await settle();
    expect(text()).toContain('No remote machines yet');
    expect(button('Add machine')).toBeDefined();
    await view.unmount();
  });

  test('online shows the dot and a chip for each thing it can run; offline shows last seen and Start it with the owner’s steps', async () => {
    const { client } = fake({
      devices: [registered('a', 'Mac mini'), registered('b', 'Android VM 1')],
      live: [linked('a', 'Mac mini', ['ios', 'watchos', 'browser'])],
    });
    const view = await mount(<MachinesTab client={client} now={() => NOW_MS} />);
    await settle();
    const online = must(document.body.querySelector('[data-machine-state="online"]'), 'the online row');
    expect(online.querySelector('[aria-label="Online"]')).not.toBeNull();
    const chips = [...document.body.querySelectorAll('[aria-label="Mac mini can run"] li')].map(li => li.textContent);
    expect(chips).toEqual(['iPhone and iPad', 'Watch', 'Browsers']);
    const offline = must(document.body.querySelector('[data-machine-state="offline"]'), 'the offline row');
    expect(offline.textContent).toContain('Offline · last seen');
    const start = must(document.body.querySelector('[data-machine-start]'), 'Start it');
    expect(start.textContent).toContain('Ferretry never starts one');
    await view.unmount();
  });

  test('a machine that asks for the passkey first: it says so with the way to it, and a list that stands stays', async () => {
    const { client } = fake({ devices: [registered('a', 'Mac mini')] });
    const ticks: (() => void)[] = [];
    const realSetInterval = globalThis.setInterval;
    globalThis.setInterval = ((run: () => void) => {
      ticks.push(run);
      return 0;
    }) as never;
    try {
      const guarded = {
        call: async <A,>(route: string, init?: { quiet?: boolean }): Promise<A> => {
          if (init?.quiet !== false)
            throw Object.assign(new Error('needs a passkey confirmation'), {
              status: 403,
              code: 'grant_step_up_required',
            });
          return await client.call<A>(route);
        },
      };
      const view = await mount(<MachinesTab client={guarded} now={() => NOW_MS} />);
      await settle();
      expect(document.body.querySelector('[data-machines-failure]')).toBeNull();
      expect(document.body.querySelector('[data-confirm-to-see]')?.textContent).toBe(
        'This machine wants your passkey before it shows its remote machines.Confirm it’s you to see this',
      );
      await press('Confirm it’s you to see this');
      await settle();
      expect(text()).toContain('Mac mini');
      expect(document.body.querySelector('[data-confirm-to-see]')).toBeNull();
      // The minute is over and the list reads again by itself: what stands stays, says that it may be old, and nothing calls it a failure.
      await interact(async () => {
        for (const run of ticks) run();
      });
      await settle();
      expect(text()).toContain('Mac mini');
      expect(text()).toContain('What you see here may be old.');
      expect(document.body.querySelector('[data-machines-failure]')).toBeNull();
      await press('Confirm it’s you to see this');
      await settle();
      expect(text()).not.toContain('may be old');
      await view.unmount();
    } finally {
      globalThis.setInterval = realSetInterval;
    }
  });

  test('a failed read is a stated reason, never "no machines"', async () => {
    const view = await mount(<MachinesTab client={fake({ failList: true }).client} now={() => NOW_MS} />);
    await settle();
    expect(must(document.body.querySelector('[data-machines-failure]'), 'the failure').textContent).toBe(
      'The machine did not answer.',
    );
    expect(text()).not.toContain('No remote machines yet');
    await view.unmount();
  });
});

describe('revoke', () => {
  test('one ask that names the machine; Cancel sends nothing; Revoke sends the id and the row goes', async () => {
    const { client, calls } = fake({
      devices: [registered('a', 'Mac mini')],
      live: [linked('a', 'Mac mini', ['ios'])],
    });
    const view = await mount(<MachinesTab client={client} now={() => NOW_MS} />);
    await settle();
    await press('Revoke Mac mini');
    expect(must(document.body.querySelector('[data-machine-revoke-ask]'), 'the ask').textContent).toContain(
      'Mac mini will disconnect now',
    );
    expect(text()).toContain('Revoke Mac mini?');
    await press('Cancel');
    expect(calls.some(c => c.route.startsWith('DELETE'))).toBe(false);
    await press('Revoke Mac mini');
    await press('Revoke');
    await settle();
    expect(calls.filter(c => c.route.startsWith('DELETE'))).toEqual([
      { route: 'DELETE /v1/pair/devices/:deviceId', init: { params: { deviceId: registered('a', 'Mac mini').id } } },
    ]);
    expect(text()).toContain('No remote machines yet');
    await view.unmount();
  });

  test('a failed revoke stays on screen through the 10 s list refresh, and the next act clears it', async () => {
    const ticks: (() => void)[] = [];
    const realSetInterval = globalThis.setInterval;
    globalThis.setInterval = ((run: () => void, ms?: number) => {
      if (ms !== 10_000) return realSetInterval(run, ms);
      ticks.push(run);
      return 0;
    }) as unknown as typeof setInterval;
    try {
      const { client } = fake({
        devices: [registered('a', 'Mac mini')],
        live: [linked('a', 'Mac mini', ['ios'])],
        failRevoke: true,
      });
      const view = await mount(<MachinesTab client={client} now={() => NOW_MS} />);
      await settle();
      await press('Revoke Mac mini');
      await press('Revoke');
      await settle();
      const failure = (): string | undefined =>
        document.body.querySelector('[data-machines-failure]')?.textContent ?? undefined;
      expect(failure()).toBe('The machine would not let go.');
      // The list reads again, as it does every 10 s: the sentence is not its to clear.
      await interact(async () => {
        for (const run of ticks) run();
      });
      await settle();
      expect(failure()).toBe('The machine would not let go.');
      await view.unmount();
    } finally {
      globalThis.setInterval = realSetInterval;
    }
  });
});

describe('Add machine', () => {
  test('mints a worker code, shows the install line hidden from screen readers with a counting-down timer, and clears on Done', async () => {
    const { client, calls } = fake();
    const view = await mount(<MachinesTab client={client} now={() => NOW_MS} />);
    await settle();
    await press('Add machine');
    await settle();
    expect(calls.find(c => c.route === 'POST /v1/pair/code')?.init).toEqual({ body: { kind: 'worker' } });
    const install = must(document.body.querySelector('[data-machine-install]'), 'the install line');
    expect(install.getAttribute('aria-hidden')).toBe('true');
    expect(install.textContent).toStartWith("fyw register 'https://pwa.example.test/pair#");
    expect(must(document.body.querySelector('[role="timer"]'), 'the timer').textContent).toBe('2:00');
    expect(document.body.querySelector('[role="timer"]')?.getAttribute('aria-live')).toBe('off');
    // Nothing here asks about commands (no shell around this page), so the dialog does not point at a question that is not there.
    const keep = must(document.body.querySelector('[data-machine-keep]'), 'what keeps it connected');
    expect(keep.textContent).not.toContain('question about commands');
    expect(keep.querySelector('details')?.open).toBe(true);
    // The QR is drawn here and its name never says what it encodes.
    expect(document.body.querySelector('[data-machine-qr]')?.getAttribute('aria-label')).toBe(
      'Code for the new machine',
    );
    // The page holds the pairing-screen marker for exactly as long as the code is shown.
    expect(document.head.querySelector(PAIRING_SCREEN_SELECTOR)).not.toBeNull();
    await press('Copy the install line');
    await press('Done');
    await settle();
    // Closing with the code unused turns it off now, by its pairing id and never by the code.
    expect(calls.filter(c => c.route === 'DELETE /v1/pair/code/:pairingId')).toEqual([
      { route: 'DELETE /v1/pair/code/:pairingId', init: { params: { pairingId: mint().pairingId } } },
    ]);
    expect(document.body.querySelector('[data-machine-install]')).toBeNull();
    expect(document.head.querySelector(PAIRING_SCREEN_SELECTOR)).toBeNull();
    await view.unmount();
  });

  test('the line that keeps it connected: after the question about commands, for commands; the rest is folded and says what it means', async () => {
    const said = async (commands: 'yes' | 'asked' | 'not-here') => {
      const view = await mount(<KeepConnected commands={commands} />);
      const keep = must(document.body.querySelector('[data-machine-keep]'), 'what keeps it connected');
      const lines = [...keep.querySelectorAll('li')].map(line => line.textContent ?? '');
      const answer = [keep.querySelector('p')?.textContent, keep.querySelector('details')?.open, lines] as const;
      await view.unmount();
      return answer;
    };
    const rest = [
      'Android phones and emulators there: fyw install --offer android',
      'Your own browser profiles there: fyw install --offer browser. Pages then open on that computer without asking you.',
    ];
    expect(await said('asked')).toEqual([
      'First answer the question about commands below. Then your line stands here.',
      false,
      rest,
    ]);
    expect(await said('yes')).toEqual(['Then keep it connected with fyw install --offer terminal.', false, rest]);
    expect(await said('not-here')).toEqual(['Then keep it connected with the line for what it is for.', true, rest]);
  });

  test('leaving the tab with a code on screen turns the code off too', async () => {
    const { client, calls } = fake();
    const view = await mount(<MachinesTab client={client} now={() => NOW_MS} />);
    await settle();
    await press('Add machine');
    await settle();
    expect(calls.some(c => c.route === 'DELETE /v1/pair/code/:pairingId')).toBe(false);
    await view.unmount();
    expect(calls.filter(c => c.route === 'DELETE /v1/pair/code/:pairingId')).toHaveLength(1);
  });

  test('a code that could not be turned off is said, and stays said', async () => {
    const { client } = fake({ failRevokeCode: true });
    const view = await mount(<MachinesTab client={client} now={() => NOW_MS} />);
    await settle();
    await press('Add machine');
    await settle();
    await press('Done');
    await settle();
    expect(must(document.body.querySelector('[data-machines-failure]'), 'the failure').textContent).toContain(
      'could not be turned off',
    );
    await view.unmount();
  });

  test('an expired code says so, a mint with no relay says why there is no link, and neither shows an install line', async () => {
    for (const [mintAs, says] of [
      [mint({ expiresAt: new Date(NOW_MS - 1_000).toISOString() as never }), 'This code has run out'],
      [
        mint({ daemonUrl: undefined, pairUrl: undefined, reach: undefined, refusal: 'loopback-bind' } as never),
        'no link to hand out',
      ],
    ] as const) {
      const view = await mount(<MachinesTab client={fake({ mintAs }).client} now={() => NOW_MS} />);
      await settle();
      await press('Add machine');
      await settle();
      expect(text()).toContain(says);
      expect(document.body.querySelector('[data-machine-install]')).toBeNull();
      await press('Done');
      await view.unmount();
    }
  });

  test('a refused mint (no passkey) is shown as the daemon’s sentence and no code appears', async () => {
    const { client } = fake();
    const refusing = {
      call: async <A,>(route: string, init?: Call['init']): Promise<A> => {
        if (route === 'POST /v1/pair/code') throw new Error('Confirm it is you with your passkey.');
        return client.call<A>(route, init);
      },
    };
    const view = await mount(<MachinesTab client={refusing} now={() => NOW_MS} />);
    await settle();
    await press('Add machine');
    await settle();
    expect(must(document.body.querySelector('[data-machines-failure]'), 'the failure').textContent).toBe(
      'Confirm it is you with your passkey.',
    );
    expect(document.body.querySelector('[data-machine-install]')).toBeNull();
    await view.unmount();
  });
});
