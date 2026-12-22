import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { installManualClock, type ManualClock, mount } from '@ferretry/app/testing';
import { FormField } from '../../../app/lib/form-parts.tsx';
import { ferretTitles } from '../../../app/lib/callsign.ts';
import { wardenClientOf } from '../../../app/lib/warden-client.ts';
import { daemonReach, homeClientFactory, wardenClientFactory } from '../../../app/lib/warden-clients.ts';
import { daemonConnection } from '../../../app/lib/machine.ts';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { FAKE_PROPOSAL, FAKE_VIEW } from '../../support/app/dialog-rules.ts';
import { wardenConfig } from '../../support/app/warden.ts';
import { readSpeedups } from '../../../app/lib/speedups.ts';

describe('FormField', () => {
  it('should show the daemon’s error beside the field as an alert, and nothing when there is none', async () => {
    const failed = await mount(
      <FormField error="must be a number" help="seconds" id="every" label="Every">
        <input id="every" />
      </FormField>,
    );
    const fine = await mount(
      <FormField error={null} id="every" label="Every">
        <input id="every" />
      </FormField>,
    );
    try {
      expect(failed.container.querySelector('[role="alert"]')?.textContent).toBe('must be a number');
      expect(failed.container.querySelector('.fy-action-form__help')?.textContent).toBe('seconds');
      expect(fine.container.querySelector('[role="alert"]')).toBeNull();
    } finally {
      await failed.unmount();
      await fine.unmount();
    }
  });
});

describe('ferretTitles', () => {
  it('should title a ferret by its task, else its folder, else its callsign, else its id', () => {
    expect(ferretTitles({ id: 'x', name: 'ms-98', task: 'fix the badge' })).toEqual({
      title: 'fix the badge',
      ferret: 'Ms-98',
    });
    expect(ferretTitles({ id: 'x', name: 'ms-98', cwd: '/work/board/' })).toEqual({ title: 'board', ferret: 'Ms-98' });
    expect(ferretTitles({ id: 'x', name: 'ms-98' })).toEqual({ title: 'Ms-98', ferret: null });
    expect(ferretTitles({ id: 'x', cwd: '/work/board' })).toEqual({ title: 'board', ferret: null });
    expect(ferretTitles({ id: 'sess-1' })).toEqual({ title: 'sess-1', ferret: null });
  });
});

describe('wardenClientOf', () => {
  it('should parse what a settings patch answers', async () => {
    const config = wardenConfig();
    const calls: string[] = [];
    const client = wardenClientOf({
      call: async (route: string) => {
        calls.push(route);
        return { config, accounts: config.accounts, warnings: ['held'] };
      },
      subscribe: () => () => {},
    } as never);

    const view = await client.updateConfig({});

    expect(calls).toEqual(['PATCH /v1/warden/config']);
    expect(view.warnings).toEqual(['held']);
  });

  it('should send a run its own request id, a new one for each sweep (the route is exactly-once per id)', async () => {
    const sent: { route: string; init: unknown }[] = [];
    const client = wardenClientOf({
      call: async (route: string, init?: unknown) => {
        sent.push({ route, init });
        return { sweptAt: '2026-12-09T12:00:00.000Z', flags: [] };
      },
      subscribe: () => () => {},
    } as never);

    await client.run();
    await client.run(true);

    const ids = sent.map(call => (call.init as { headers: Record<string, string> }).headers['x-fy-request-id']);
    expect(sent.map(call => call.route)).toEqual(['POST /v1/warden/run', 'POST /v1/warden/run']);
    expect(sent.map(call => (call.init as { body: unknown }).body)).toEqual([{ spawn: false }, { spawn: true }]);
    expect(ids[0]).toBeString();
    expect(ids[1]).toBeString();
    expect(ids[0]).not.toBe(ids[1]);
  });

  it('should read the screens Ferretry clears, and answer a teach request with the proposal the daemon made', async () => {
    const calls: string[] = [];
    const client = wardenClientOf({
      call: async (route: string) => {
        calls.push(route);
        return route.startsWith('GET') ? FAKE_VIEW : { proposal: FAKE_PROPOSAL, saved: false, heldFor: [] };
      },
      subscribe: () => () => {},
    } as never);

    const view = await client.dialogRules();
    const answer = await client.learnDialog({ ferret: 'ada' });

    expect(calls).toEqual(['GET /v1/warden/dialog/rules', 'POST /v1/warden/dialog/learn']);
    expect(view.builtIn.length).toBeGreaterThan(0);
    expect(answer.proposal.ferret).toBe('ada');
  });
});

describe('daemonReach', () => {
  const own = { call: async () => 'own' } as unknown as PluginClient;
  const other = { call: async () => 'other' } as unknown as PluginClient;
  const home = daemonConnection({ daemonId: 'd1', daemonName: 'laptop' });
  const reach = daemonReach(home, own, new Map([['d2', other]]));

  it('should answer the half’s own client for its daemon, and the Warden’s row client for another', async () => {
    expect(await reach(home)).toBe(own);
    expect(await reach(daemonConnection({ daemonId: 'd2', daemonName: 'desk' }))).toBe(other);
  });

  it('should refuse, saying so, for a machine with no Warden row (not connected yet, or the Warden off there)', async () => {
    await expect(reach(daemonConnection({ daemonId: 'd3', daemonName: 'tower' }))).rejects.toThrow(
      'This device cannot reach the Warden on that machine yet.',
    );
  });
});

describe('daemonReach — a machine still connecting (m2)', () => {
  const own = { call: async () => 'own' } as unknown as PluginClient;
  const other = { call: async () => 'other' } as unknown as PluginClient;
  const home = daemonConnection({ daemonId: 'd1', daemonName: 'laptop' });
  const d2 = daemonConnection({ daemonId: 'd2', daemonName: 'desk' });
  // The reach polls on the page's timers and `Date.now`: both are a hand-moved clock here, so the wait costs no real time.
  let clock: ManualClock;
  beforeEach(() => {
    clock = installManualClock();
  });
  afterEach(() => clock.restore());
  const elapse = async (milliseconds: number): Promise<void> => {
    for (let spent = 0; spent < milliseconds; spent += 10) {
      clock.advance(10);
      await new Promise<void>(resolve => setImmediate(resolve));
    }
  };

  it('m2 waits for the row of a machine that is still connecting, then answers it', async () => {
    const rows = new Map<string, PluginClient>();
    const reach = daemonReach(home, own, {
      clients: () => rows,
      whyNone: () => ({ waiting: true, line: 'Checking what this daemon offers…' }),
    });
    const pending = reach(d2);
    setTimeout(() => rows.set('d2', other), 150);
    await elapse(400);
    expect(await pending).toBe(other);
  });

  it('m2 says the machine’s own sentence at once for a Warden that is paused or off there', async () => {
    const reach = daemonReach(home, own, {
      clients: () => new Map(),
      whyNone: () => ({ waiting: false, line: 'Warden is off on this daemon.' }),
    });
    await expect(reach(d2)).rejects.toThrow('Warden is off on this daemon.');
  });

  it('R2-n1 a row the shell allows before the row map has caught up is one more loop, not an end', async () => {
    const rows = new Map<string, PluginClient>();
    const reach = daemonReach(home, own, { clients: () => rows, whyNone: () => undefined });
    const pending = reach(d2);
    setTimeout(() => rows.set('d2', other), 150);
    await elapse(400);
    expect(await pending).toBe(other);
  });

  it('m2 gives up with the machine’s sentence when the wait runs out', async () => {
    const reach = daemonReach(home, own, {
      clients: () => new Map(),
      whyNone: () => ({ waiting: true, line: 'Checking what this daemon offers…' }),
      waitMs: 150,
    });
    const refused = expect(reach(d2)).rejects.toThrow('Checking what this daemon offers…');
    await elapse(400);
    await refused;
  });
});

describe('the Warden client factories', () => {
  const config = wardenConfig();
  const answering = (calls: string[]) =>
    ({
      call: async (route: string) => {
        calls.push(route);
        return { config, accounts: config.accounts, warnings: [] };
      },
      subscribe: () => () => {},
    }) as unknown as PluginClient;

  it('should read through the reached client of the machine asked for', async () => {
    const calls: string[] = [];
    const factory = wardenClientFactory(async () => answering(calls));
    await (await factory(daemonConnection({ daemonId: 'd2', daemonName: 'desk' }))).config();
    expect(calls).toEqual(['GET /v1/warden/config']);
  });

  it('should read a panel’s one daemon through its own client, whatever it is asked', async () => {
    const calls: string[] = [];
    const factory = homeClientFactory(answering(calls));
    await (await factory(daemonConnection({ daemonId: 'elsewhere', daemonName: 'x' }))).config();
    expect(calls).toEqual(['GET /v1/warden/config']);
  });
});

describe('readSpeedups', () => {
  it('reads quietly: the Warden card reads it on mount, so a step-up the machine wants must not open a prompt', async () => {
    // Arrange
    const seen: unknown[] = [];
    const client = {
      call: async (route: string, init?: unknown) => {
        seen.push([route, init]);
        return { providers: [], vault: 'ok' };
      },
    } as unknown as PluginClient;

    // Act
    await readSpeedups(client);

    // Assert
    expect(seen).toEqual([['GET /v1/speedups', { quiet: true }]]);
  });
});

describe('owner refusal client', () => {
  it('reads masked refusals and sends only the immutable id with a fresh request id', async () => {
    const id = crypto.randomUUID();
    const sent: { route: string; init?: { body?: unknown; headers?: Record<string, string> } }[] = [];
    const client = wardenClientOf({
      call: async (route: string, init?: { body?: unknown; headers?: Record<string, string> }) => {
        sent.push({ route, init });
        return route.startsWith('GET')
          ? [{ id, ferret: 'builder', command: 'git push [masked]', at: 1, state: 'refused' }]
          : { refusal: id, state: 'allowed', told: true, until: 1 };
      },
    } as never);
    expect((await client.commandRefusals!())[0]?.command).toBe('git push [masked]');
    expect(await client.overruleCommand!(id)).toEqual({ refusal: id, state: 'allowed', told: true, until: 1 });
    await client.overruleCommand!(id);
    expect(sent.map(value => value.route)).toEqual([
      'GET /v1/warden/command-refusals',
      'POST /v1/warden/command-overrule',
      'POST /v1/warden/command-overrule',
    ]);
    expect(sent[1]?.init?.body).toEqual({ refusal: id });
    expect(sent[1]?.init?.headers?.['x-fy-request-id']).toBeString();
    expect(sent[1]?.init?.headers?.['x-fy-request-id']).not.toBe(sent[2]?.init?.headers?.['x-fy-request-id']);
  });
});
