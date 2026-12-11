/**
 * A TEST BUILD ASKS NO PASSKEY (docs/grants.md, "Test builds"), app side: no prompt for a refusal, no confirmation, no
 * "Add a passkey / Not now" screen after pairing, no onboarding Passkey step, no "no passkey yet" line. The same surfaces in an
 * ordinary build (the flag off, which is what a build without the compile-time fact reads) are unchanged.
 */
import { describe, expect, it } from 'bun:test';
import { passkeysSkipped } from '../../../app/lib/passkey-skipped.ts';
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

describe('the compiled fact', () => {
  it('is off in this (ordinary) build, and a suite may say either answer', () => {
    expect(passkeysSkipped()).toBe(false);
    expect(passkeysSkipped(true)).toBe(true);
  });
});

describe('a refusal raises no prompt in a test build', () => {
  const unlock = { status: 401, body: { error: 'x', code: 'unlock_required' } };
  const stepUp = {
    status: 403,
    body: { error: 'x', code: 'grant_step_up_required', demand: { capability: 'fleet', axis: 'configure' } },
  };
  it('ordinary build: both refusals are a passkey need (unchanged)', () => {
    expect(passkeyNeed(unlock, false)).toEqual({ kind: 'unlock' });
    expect(passkeyNeed(stepUp, false)?.kind).toBe('step-up');
  });
  it('test build: neither is, so the person reads the refusal instead of a ceremony', () => {
    expect(passkeyNeed(unlock, true)).toBeUndefined();
    expect(passkeyNeed(stepUp, true)).toBeUndefined();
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
