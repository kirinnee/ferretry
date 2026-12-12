/**
 * A TEST MACHINE ASKS NO PASSKEY (docs/grants.md, "Test builds"), app side, PER MACHINE (the app is one bundle for every machine): no prompt for a refusal, no confirmation, no
 * "Add a passkey / Not now" screen after pairing, no onboarding Passkey step, no "no passkey yet" line. The same surfaces for an
 * ordinary machine (one whose health says nothing about a test instance) are unchanged, in the same app, beside a test one.
 */
import { describe, expect, it } from 'bun:test';
import { renderToString } from 'react-dom/server';
import { holdPasskeySkips, passkeysSkipped, usePasskeysSkipped } from '../../../app/lib/passkey-skipped.ts';
import { PasskeyNudge } from '../../../app/features/settings/passkey-nudge.tsx';
import { PairedNext } from '../../../app/features/pairing/paired-next.tsx';
import { PasskeyStep } from '../../../app/features/onboarding/passkey-step.tsx';
import { passkeyNeed } from '../../../app/step-up-shell.tsx';
import type { StepUpClient } from '../../../app/lib/step-up-client.ts';
import { daemonConnection } from '../../../app/shell-pairing.ts';
import { stepHostRecorder } from '../../support/app/step-host.ts';
import { interact, mount } from '../../support/app/dom.ts';

const connection = daemonConnection({
  daemonId: 'daemon-a',
  baseUrl: 'https://daemon.example.test',
  deviceId: 'device-one',
});
const OPEN = { passkeys: [], registration: 'first-window', registrationClosesAt: '2026-11-17T10:07:00.000Z' };

/** A machine that records every path it is asked. A skipped surface must not ask it anything. */
const machine = () => {
  const paths: string[] = [];
  const client = {
    request: async (path: string, schema: { parse(value: unknown): unknown }) => {
      paths.push(path);
      return schema.parse(OPEN);
    },
  } as unknown as StepUpClient;
  return { paths, create: async () => client };
};

/** The shell's reading of each machine's health, as the passkey provision leaves it. */
const health = (testMachines: readonly string[]) => {
  const listeners = new Set<() => void>();
  const state = { machines: new Set(testMachines) };
  holdPasskeySkips({
    skips: daemon => state.machines.has(daemon),
    subscribe: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  return {
    learn: (daemon: string) => {
      state.machines = new Set([...state.machines, daemon]);
      for (const listener of listeners) listener();
    },
  };
};

describe('the per-machine fact', () => {
  it('is off for every machine until its health says so, and for a machine nobody knows', () => {
    holdPasskeySkips(undefined);
    expect(passkeysSkipped('daemon-a')).toBe(false);
    expect(passkeysSkipped(undefined)).toBe(false);
    health([]);
    expect(passkeysSkipped('daemon-a')).toBe(false);
  });

  it("is each machine's own: a test machine skips, its neighbour in the same app does not", () => {
    health(['daemon-try']);
    expect(passkeysSkipped('daemon-try')).toBe(true);
    expect(passkeysSkipped('daemon-real')).toBe(false);
  });
});

describe('two machines in one app, each its own', () => {
  const unlock = { status: 401, body: { error: 'x', code: 'unlock_required' } };
  const stepUp = { status: 403, body: { error: 'x', code: 'grant_step_up_required' } };
  it('a challenge the daemon actually sends raises the prompt, for a machine read as a test one and a real one alike', () => {
    health(['daemon-try']);
    expect(passkeysSkipped('daemon-try')).toBe(true);
    expect(passkeyNeed(unlock)).toEqual({ kind: 'unlock' });
    expect(passkeyNeed(stepUp)).toEqual({ kind: 'step-up' });
  });

  it('a machine still READ as a test one (its health failed to refresh) but now answers unlock_required still raises the prompt', () => {
    // The reviewer's repro: the retained warning stays through the health hiccup, yet the real challenge is not suppressed.
    health(['daemon-preview']);
    expect(passkeysSkipped('daemon-preview')).toBe(true);
    expect(passkeyNeed({ status: 401, body: { error: 'Unlock first.', code: 'unlock_required' } })).toEqual({
      kind: 'unlock',
    });
    expect(passkeyNeed({ status: 403, body: { code: 'grant_step_up_required' } })).toEqual({ kind: 'step-up' });
  });

  it('a machine that says it is a test instance AFTER the page drew changes what the page shows', async () => {
    const source = health([]);
    const world = machine();
    let moved = 0;
    const screen = await mount(
      <PairedNext
        connection={connection}
        createClient={world.create}
        offer={{ supported: () => true, now: () => Date.parse('2026-11-17T10:00:00.000Z') }}
        onContinue={() => (moved += 1)}
      />,
    );
    try {
      await interact(async () => await Promise.resolve());
      expect(moved).toBe(0);
      await interact(async () => source.learn('daemon-a'));
      expect(moved).toBe(1);
    } finally {
      await screen.unmount();
    }
  });

  it('the pairing offer and the nudge follow THEIR machine: shown for a real one, absent for the test one', async () => {
    health(['daemon-try']);
    const test = daemonConnection({
      daemonId: 'daemon-try',
      baseUrl: 'https://t.example.test',
      deviceId: 'device-one',
    });
    for (const [machineConnection, shown] of [
      [connection, true],
      [test, false],
    ] as const) {
      const world = machine();
      const screen = await mount(
        <PasskeyNudge
          connection={machineConnection}
          onOpenSecurity={() => undefined}
          createClient={world.create}
          storage={() => ({ getItem: () => null, setItem: () => undefined })}
        />,
      );
      await interact(async () => await Promise.resolve());
      await interact(async () => await Promise.resolve());
      try {
        expect(screen.container.querySelector('[data-passkey-nudge]') !== null).toBe(shown);
        if (!shown) expect(world.paths).toEqual([]);
      } finally {
        await screen.unmount();
      }
    }
  });

  it('the onboarding step is offered for a real machine and skipped for the test one', async () => {
    health(['daemon-try']);
    const test = daemonConnection({
      daemonId: 'daemon-try',
      baseUrl: 'https://t.example.test',
      deviceId: 'device-one',
    });
    for (const [machineConnection, decision] of [
      [connection, 'shown'],
      [test, 'skipped'],
    ] as const) {
      const world = machine();
      const harness = stepHostRecorder('client');
      const screen = await mount(
        <PasskeyStep
          step={harness.host}
          connection={machineConnection}
          createClient={world.create}
          supported={() => true}
          now={() => Date.parse('2026-11-17T10:00:00.000Z')}
        />,
      );
      await interact(async () => await Promise.resolve());
      await interact(async () => await Promise.resolve());
      try {
        expect(harness.decision).toBe(decision);
      } finally {
        await screen.unmount();
      }
    }
  });
});

describe('a refusal the daemon sends always raises the prompt, in a test build too', () => {
  const unlock = { status: 401, body: { error: 'x', code: 'unlock_required' } };
  const stepUp = {
    status: 403,
    body: { error: 'x', code: 'grant_step_up_required', demand: { capability: 'fleet', axis: 'configure' } },
  };
  it('both refusals are a passkey need whatever the app believes about the machine', () => {
    health(['daemon-try']);
    expect(passkeyNeed(unlock)).toEqual({ kind: 'unlock' });
    expect(passkeyNeed(stepUp)?.kind).toBe('step-up');
  });
});

describe('the "Add a passkey / Not now" screen after pairing', () => {
  const draw = async (skipped: boolean) => {
    const world = machine();
    let moved = 0;
    const screen = await mount(
      <PairedNext
        connection={connection}
        createClient={world.create}
        passkeysSkipped={skipped}
        offer={{ supported: () => true, now: () => Date.parse('2026-11-17T10:00:00.000Z') }}
        onContinue={() => (moved += 1)}
      />,
    );
    await interact(async () => await Promise.resolve());
    await interact(async () => await Promise.resolve());
    return { ...world, screen, moved: () => moved };
  };

  it('ordinary build: the offer is drawn and the machine is asked', async () => {
    const drawn = await draw(false);
    try {
      expect(drawn.screen.container.querySelector('[data-first-passkey-offer]')).not.toBeNull();
      expect(drawn.paths).toContain('/v1/passkeys');
      expect(drawn.moved()).toBe(0);
    } finally {
      await drawn.screen.unmount();
    }
  });

  it('test build: nothing is drawn, the machine is not asked, and the page moves on once', async () => {
    const drawn = await draw(true);
    try {
      expect(drawn.screen.container.querySelector('[data-first-passkey-offer]')).toBeNull();
      expect(drawn.screen.container.textContent).not.toContain('Add a passkey');
      expect(drawn.paths).toEqual([]);
      expect(drawn.moved()).toBe(1);
    } finally {
      await drawn.screen.unmount();
    }
  });
});

describe('the onboarding Passkey step', () => {
  const draw = async (skipped: boolean) => {
    const world = machine();
    const harness = stepHostRecorder('client');
    const screen = await mount(
      <PasskeyStep
        step={harness.host}
        connection={connection}
        createClient={world.create}
        passkeysSkipped={skipped}
        supported={() => true}
        now={() => Date.parse('2026-11-17T10:00:00.000Z')}
      />,
    );
    await interact(async () => await Promise.resolve());
    await interact(async () => await Promise.resolve());
    return { ...world, harness, screen };
  };

  it('ordinary build: the step is offered (ready), exactly as on a real install', async () => {
    const drawn = await draw(false);
    try {
      expect(drawn.harness.decision).toBe('shown');
    } finally {
      await drawn.screen.unmount();
    }
  });

  it('test build: the step skips at once as not needed and asks the machine nothing, so the rail never waits on it', async () => {
    const drawn = await draw(true);
    try {
      expect(drawn.harness.decision).toBe('skipped');
      expect(drawn.harness.calls.some(call => call.kind === 'skip')).toBe(true);
      expect(drawn.paths).toEqual([]);
    } finally {
      await drawn.screen.unmount();
    }
  });
});

describe('the "no passkey yet" line', () => {
  const draw = async (skipped: boolean) => {
    const world = machine();
    const screen = await mount(
      <PasskeyNudge
        connection={connection}
        onOpenSecurity={() => undefined}
        createClient={world.create}
        passkeysSkipped={skipped}
        storage={() => ({ getItem: () => null, setItem: () => undefined })}
      />,
    );
    await interact(async () => await Promise.resolve());
    await interact(async () => await Promise.resolve());
    return { ...world, screen };
  };

  it('ordinary build: shown when a passkey could be added', async () => {
    const drawn = await draw(false);
    try {
      expect(drawn.screen.container.querySelector('[data-passkey-nudge]')).not.toBeNull();
    } finally {
      await drawn.screen.unmount();
    }
  });

  it('test build: never drawn and the machine is not asked', async () => {
    const drawn = await draw(true);
    try {
      expect(drawn.screen.container.querySelector('[data-passkey-nudge]')).toBeNull();
      expect(drawn.paths).toEqual([]);
    } finally {
      await drawn.screen.unmount();
    }
  });
});

describe('the hook on a server render', () => {
  const Probe = () => <span>{usePasskeysSkipped('daemon-try') ? 'skipped' : 'asks'}</span>;
  it('never reads the machine health there: a test machine still renders as one that asks', () => {
    health(['daemon-try']);
    expect(renderToString(<Probe />)).toContain('asks');
  });
});

describe('the hook with no source held', () => {
  it('draws as a machine that asks and subscribes to nothing', async () => {
    holdPasskeySkips(undefined);
    const Probe = () => <span data-probe>{usePasskeysSkipped('daemon-a') ? 'skipped' : 'asks'}</span>;
    const screen = await mount(<Probe />);
    try {
      expect(screen.container.textContent).toBe('asks');
    } finally {
      await screen.unmount();
    }
  });
});
