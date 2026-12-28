import { describe, expect, test } from 'bun:test';
import type { SharedCredential } from '@ferretry/kernel/contract';
import { ok } from '@ferretry/std';
import { type LaunchPart, type LoginCredentialAnswer, PERSON_ORIGIN } from '../../../../contract/index.ts';
import {
  emptyChildEnvironment,
  FakeHarness,
  FakeRunner,
  fenced,
  ferretId,
  T0,
} from '../../../../contract/testing/index.ts';
import { FerretsService, type FerretsPorts } from '../../../../daemon/lib/ferrets/service.ts';
import { FerretRegistry } from '../../../../daemon/lib/registry/registry.ts';
import { FerretTokenDirectory } from '../../../../daemon/lib/tokens/tokens.ts';
import { NO_ASKS } from '../../../support/no-asks.ts';

/**
 * A ferret on a login whose sign-in is a FILE (Codex's `auth.json`) is refused, before any token or pane, when Logins says
 * the file cannot be used; and when it can, the kernel's shared credential reaches the harness as `spec.credential`, on
 * every launch (start, resume, revive). Fake values only; nothing here reads a real home or a real login.
 */

/** A stand-in for the kernel's opaque object: Ferrets only carries it, never opens it. */
const CREDENTIAL = Object.freeze(Object.create(null)) as SharedCredential;

function fixture(options: {
  readonly loginCredential?: FerretsPorts['loginCredential'];
  readonly machineCredential?: FerretsPorts['machineCredential'];
  readonly machine?: boolean;
  readonly parts?: readonly LaunchPart[];
}) {
  const registry = new FerretRegistry([]);
  const tokens = new FerretTokenDirectory();
  const harness = new FakeHarness('codex');
  if (options.machine) Object.assign(harness, { accepts: [], runtime: { signIn: 'machine' } });
  const runner = new FakeRunner();
  let tokenSaves = 0;
  let next = 0;
  const takerSaw: object[] = [];
  const ports: FerretsPorts = {
    now: () => T0,
    newId: () => {
      next += 1;
      return ferretId(`f${next}`);
    },
    newName: taken => {
      for (let n = 1; ; n += 1) if (!taken(`fern${n}`)) return `fern${n}`;
    },
    save: async () => {},
    saveTokens: async () => {
      tokenSaves += 1;
    },
    harness: key => (key === 'codex' ? harness : undefined),
    harnessKeys: () => ['codex'],
    runner: () => runner,
    decide: async () => ({ allow: true }),
    launchParts: () => [
      {
        parts: async spec => {
          takerSaw.push(spec);
          return options.parts ?? [];
        },
      },
    ],
    sitrepSources: () => [],
    instructions: () => [],
    folder: path => ok(fenced(path)),
    changed: () => {},
    ...(options.loginCredential === undefined ? {} : { loginCredential: options.loginCredential }),
    ...(options.machineCredential === undefined ? {} : { machineCredential: options.machineCredential }),
    vault: { childEnvironment: async () => ok(emptyChildEnvironment()) },
    asks: NO_ASKS,
  };
  return {
    harness,
    runner,
    registry,
    tokenSaves: () => tokenSaves,
    takerSaw,
    service: new FerretsService(registry, tokens, ports),
  };
}

const answering =
  (answer: LoginCredentialAnswer, asked: [string, string][] = []): NonNullable<FerretsPorts['loginCredential']> =>
  async (login, harness) => {
    asked.push([login, harness]);
    return answer;
  };

describe('a ferret on a login with a sign-in file', () => {
  test('15: an unavailable answer refuses the start as login_unavailable with the sentence, and nothing starts', async () => {
    const sentence = 'the login team is not signed in; sign it in from Logins and start the ferret again';
    const f = fixture({ loginCredential: answering({ kind: 'unavailable', sentence }) });

    const started = await f.service.start(
      { folder: '/work', harness: 'codex', login: 'team', by: 'owner' },
      PERSON_ORIGIN,
    );

    expect(started.ok).toBe(false);
    if (started.ok) return;
    expect(started.error.code).toBe('login_unavailable');
    expect(started.error.reason).toBe(sentence);
    expect(f.runner.starts).toBe(0);
    expect(f.harness.prepared).toHaveLength(0);
    expect(f.harness.launched).toHaveLength(0);
    // No token was issued or saved, and the record settled as a failed start.
    expect(f.tokenSaves()).toBe(0);
    const [record] = f.registry.list();
    expect(record?.state).toBe('stopped');
    expect((await f.service.get(record?.id as never))?.cause).toEqual({ kind: 'start_failed', explained: sentence });
  });

  test('15: a port that throws fails closed with a fixed sentence that quotes nothing it threw', async () => {
    const f = fixture({
      loginCredential: async () => {
        throw new Error('ENOENT /home/someone/auth.json sk-secret');
      },
    });

    const started = await f.service.start(
      { folder: '/work', harness: 'codex', login: 'team', by: 'owner' },
      PERSON_ORIGIN,
    );

    expect(started.ok).toBe(false);
    if (started.ok) return;
    expect(started.error.code).toBe('login_unavailable');
    expect(started.error.reason).toBe('the login team could not be checked, so the ferret was not started');
    expect(f.runner.starts).toBe(0);
  });

  test('16: a file answer reaches prepareHome and start as spec.credential', async () => {
    const f = fixture({ loginCredential: answering({ kind: 'file', credential: CREDENTIAL }) });

    const started = await f.service.start(
      { folder: '/work', harness: 'codex', login: 'team', by: 'owner' },
      PERSON_ORIGIN,
    );

    expect(started.ok).toBe(true);
    expect(f.harness.prepared[0]?.credential).toBe(CREDENTIAL);
    expect(f.harness.launched[0]?.credential).toBe(CREDENTIAL);
    expect(f.harness.launched[0]?.parts).toEqual([]);
  });

  test('F1: a launch.parts taker is handed the spec without the credential, while the harness still gets it', async () => {
    const f = fixture({ loginCredential: answering({ kind: 'file', credential: CREDENTIAL }) });

    const started = await f.service.start(
      { folder: '/work', harness: 'codex', login: 'team', by: 'owner' },
      PERSON_ORIGIN,
    );

    expect(started.ok).toBe(true);
    expect(f.takerSaw).toHaveLength(1);
    expect('credential' in (f.takerSaw[0] as object)).toBe(false);
    expect(f.harness.launched[0]?.credential).toBe(CREDENTIAL);
  });

  test('16: start, resume and revive each ask again, so each launch carries a credential minted for it', async () => {
    const asked: [string, string][] = [];
    const first = Object.freeze(Object.create(null)) as SharedCredential;
    const second = Object.freeze(Object.create(null)) as SharedCredential;
    const third = Object.freeze(Object.create(null)) as SharedCredential;
    const answers = [first, second, third];
    const f = fixture({
      loginCredential: async (login, harness) => {
        asked.push([login, harness]);
        return { kind: 'file', credential: answers[asked.length - 1] as SharedCredential };
      },
    });

    const started = await f.service.start(
      { folder: '/work', harness: 'codex', login: 'team', by: 'owner' },
      PERSON_ORIGIN,
    );
    if (!started.ok) throw new Error('start refused');
    await f.service.stop(started.value, 'now');
    expect((await f.service.resume(started.value, undefined, { origin: PERSON_ORIGIN })).ok).toBe(true);
    await f.service.stop(started.value, 'now');
    expect((await f.service.resume(started.value, 'carry on', { origin: PERSON_ORIGIN })).ok).toBe(true);

    expect(asked).toEqual([
      ['team', 'codex'],
      ['team', 'codex'],
      ['team', 'codex'],
    ]);
    expect(f.harness.launched.map(spec => spec.credential)).toEqual([first, second, third]);
  });

  test('16: a resume whose login has since become unavailable is refused, and nothing is launched', async () => {
    let answer: LoginCredentialAnswer = { kind: 'file', credential: CREDENTIAL };
    const f = fixture({ loginCredential: async () => answer });
    const started = await f.service.start(
      { folder: '/work', harness: 'codex', login: 'team', by: 'owner' },
      PERSON_ORIGIN,
    );
    if (!started.ok) throw new Error('start refused');
    await f.service.stop(started.value, 'now');
    answer = { kind: 'unavailable', sentence: 'the login team needs signing in: The access token has expired.' };

    const resumed = await f.service.resume(started.value, undefined, { origin: PERSON_ORIGIN });

    expect(resumed.ok).toBe(false);
    if (resumed.ok) return;
    expect(resumed.error.code).toBe('login_unavailable');
    expect(f.harness.launched).toHaveLength(1);
  });

  test('a none answer, a missing port and a ferret with no login add no credential, and the port is not asked without a login', async () => {
    const asked: [string, string][] = [];
    const none = fixture({ loginCredential: answering({ kind: 'none' }, asked) });
    const unbound = fixture({});

    await none.service.start({ folder: '/work', harness: 'codex', login: 'gw', by: 'owner' }, PERSON_ORIGIN);
    await none.service.start({ folder: '/work', harness: 'codex', by: 'owner' }, PERSON_ORIGIN);
    await unbound.service.start({ folder: '/work', harness: 'codex', login: 'gw', by: 'owner' }, PERSON_ORIGIN);

    expect(asked).toEqual([['gw', 'codex']]);
    for (const spec of [...none.harness.launched, ...unbound.harness.launched])
      expect('credential' in spec).toBe(false);
  });

  test('17: a launch.parts taker cannot set a credential, and the part kinds have no field for one', () => {
    // @ts-expect-error a launch part has no `credential` member: only Ferrets sets LaunchSpec.credential, from the login.
    const forged: LaunchPart = { kind: 'env', env: {}, credential: CREDENTIAL };
    expect(forged.kind).toBe('env');
  });

  test('17: a credential smuggled into a part is never copied onto the spec', async () => {
    const smuggled = { kind: 'env', env: {}, credential: CREDENTIAL } as unknown as LaunchPart;
    const f = fixture({ parts: [smuggled] });

    await f.service.start({ folder: '/work', harness: 'codex', by: 'owner' }, PERSON_ORIGIN);

    expect('credential' in (f.harness.launched[0] ?? {})).toBe(false);
  });
});

describe('a ferret on the machine’s own sign-in', () => {
  test('a no-login launch receives the shared credential and asks again on resume', async () => {
    const asked: string[] = [];
    const onboarding = Object.freeze(Object.create(null)) as SharedCredential;
    const f = fixture({
      machine: true,
      machineCredential: async harness => {
        asked.push(harness);
        return { kind: 'file', credential: CREDENTIAL, files: { 'onboarding.json': onboarding } };
      },
    });
    const started = await f.service.start({ folder: '/work', harness: 'codex', by: 'owner' }, PERSON_ORIGIN);
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    await f.service.stop(started.value, 'now');
    expect((await f.service.resume(started.value, undefined, { origin: PERSON_ORIGIN })).ok).toBe(true);
    expect(asked).toEqual(['codex', 'codex']);
    expect(f.harness.prepared.map(spec => spec.credential)).toEqual([CREDENTIAL, CREDENTIAL]);
    expect(f.harness.launched.map(spec => spec.credential)).toEqual([CREDENTIAL, CREDENTIAL]);
    expect(f.harness.prepared.map(spec => spec.credentialFiles)).toEqual([
      { 'onboarding.json': onboarding },
      { 'onboarding.json': onboarding },
    ]);
    expect(f.harness.launched.map(spec => spec.credentialFiles)).toEqual([
      { 'onboarding.json': onboarding },
      { 'onboarding.json': onboarding },
    ]);
    for (const spec of f.takerSaw) {
      expect('credential' in spec).toBe(false);
      expect('credentialFiles' in spec).toBe(false);
    }
  });

  test('a signed-out machine refuses before a token or pane and preserves the plain sentence', async () => {
    const sentence = 'The tool is not signed in on this machine; sign in and start the ferret again';
    const f = fixture({ machine: true, machineCredential: async () => ({ kind: 'unavailable', sentence }) });
    const started = await f.service.start({ folder: '/work', harness: 'codex', by: 'owner' }, PERSON_ORIGIN);
    expect(started.ok).toBe(false);
    if (started.ok) return;
    expect(started.error.code).toBe('login_unavailable');
    expect(started.error.reason).toBe(sentence);
    expect(f.tokenSaves()).toBe(0);
    expect(f.runner.starts).toBe(0);
    expect(f.harness.prepared).toHaveLength(0);
  });

  test('a missing or throwing source fails closed without quoting its error', async () => {
    for (const machineCredential of [
      undefined,
      async () => {
        throw new Error('/private/token fixture-secret');
      },
    ]) {
      const f = fixture({ machine: true, machineCredential });
      const started = await f.service.start({ folder: '/work', harness: 'codex', by: 'owner' }, PERSON_ORIGIN);
      expect(started.ok).toBe(false);
      if (started.ok) return;
      expect(started.error.reason).toBe(
        'the machine sign-in for codex could not be checked, so the ferret was not started',
      );
      expect(f.runner.starts).toBe(0);
    }
  });

  test('a harness without a machine sign-in never asks the machine source', async () => {
    const asked: string[] = [];
    const f = fixture({
      machineCredential: async harness => {
        asked.push(harness);
        return { kind: 'none' };
      },
    });
    expect((await f.service.start({ folder: '/work', harness: 'codex', by: 'owner' }, PERSON_ORIGIN)).ok).toBe(true);
    expect(asked).toEqual([]);
    expect('credential' in (f.harness.launched[0] ?? {})).toBe(false);
  });

  test('a machine source with no file adds no credential', async () => {
    const f = fixture({ machine: true, machineCredential: async () => ({ kind: 'none' }) });
    expect((await f.service.start({ folder: '/work', harness: 'codex', by: 'owner' }, PERSON_ORIGIN)).ok).toBe(true);
    expect('credential' in (f.harness.launched[0] ?? {})).toBe(false);
  });
});
