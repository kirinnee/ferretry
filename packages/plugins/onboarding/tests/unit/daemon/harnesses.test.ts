import { describe, expect, test } from 'bun:test';
import type { FerretsApi, HarnessInstallFacts } from '@ferretry/core-ferrets/contract';
import { isStrongModel, STRONG_MODELS, SUBSCRIPTION_REFUSAL } from '@ferretry/plugin-ferretry-harness/contract';
import { HarnessViewSchema, OnboardingViewSchema } from '../../../contract/index.ts';
import { installedHarnesses } from '../../../daemon/lib/harnesses.ts';

/** A registry stand-in: the keys it lists, and the display name each one's facts give (`undefined`: no facts). */
const registry = (names: Readonly<Record<string, string | undefined>>, fails = false) =>
  ({
    harnesses: () => {
      if (fails) throw new Error('the registry is not ready');
      return Object.keys(names);
    },
    harnessFacts: (key: string) => (names[key] === undefined ? undefined : { displayName: names[key] }),
  }) as unknown as Pick<FerretsApi, 'harnesses' | 'harnessFacts' | 'harnessInstall'>;

describe('the harnesses installed on this machine', () => {
  test("carry the built-in agent's own subscription sentence, and no other tool does", () => {
    const views = installedHarnesses(
      registry({ 'ferretry-free': 'Ferretry (free)', 'ferretry-strict': 'Ferretry (strict)', codex: 'Codex' }),
    );
    expect(views.map(view => view.subscriptionRefusal)).toEqual([
      SUBSCRIPTION_REFUSAL,
      SUBSCRIPTION_REFUSAL,
      undefined,
    ]);
    for (const view of views) expect(HarnessViewSchema.safeParse(view).success).toBe(true);
  });

  test("are the registry's keys, each with the name its own facts give, in registry order", () => {
    expect(
      installedHarnesses(registry({ codex: 'Codex', 'claude-code': 'Claude Code', 'fake-third': 'Fake Third' })),
    ).toEqual([
      { key: 'codex', label: 'Codex' },
      { key: 'claude-code', label: 'Claude Code' },
      { key: 'fake-third', label: 'Fake Third' },
    ]);
  });

  test('leave out a key whose facts the registry cannot give: it cannot be named to a person', () => {
    expect(installedHarnesses(registry({ codex: 'Codex', ghost: undefined }))).toEqual([
      { key: 'codex', label: 'Codex' },
    ]);
  });

  test('carry what each one accepts and whether it is installed: installed, not installed with its reason, and still checking', () => {
    const named = { 'claude-code': 'Claude Code', antigravity: 'Antigravity', opencode: 'OpenCode', codex: 'Codex' };
    const facts: Record<string, HarnessInstallFacts> = {
      'claude-code': { accepts: ['anthropic', 'api-key'], install: { found: true, version: '2.1.0' } },
      antigravity: {
        accepts: [],
        install: { found: false, reason: 'Install the Antigravity CLI (agy) and sign in to it once on this machine' },
      },
      opencode: { accepts: ['api-key', 'proxy', 'endpoint'], install: { found: true, version: '1.4.2' } },
      codex: { accepts: ['openai', 'api-key'] },
    };
    const ferrets = { ...registry(named), harnessInstall: (key: string) => facts[key] };
    expect(installedHarnesses(ferrets)).toEqual([
      {
        key: 'claude-code',
        label: 'Claude Code',
        accepts: ['anthropic', 'api-key'],
        install: { found: true, version: '2.1.0' },
      },
      {
        key: 'antigravity',
        label: 'Antigravity',
        accepts: [],
        install: { found: false, reason: 'Install the Antigravity CLI (agy) and sign in to it once on this machine' },
      },
      {
        key: 'opencode',
        label: 'OpenCode',
        accepts: ['api-key', 'proxy', 'endpoint'],
        install: { found: true, version: '1.4.2' },
      },
      { key: 'codex', label: 'Codex', accepts: ['openai', 'api-key'] },
    ]);
    for (const view of installedHarnesses(ferrets)) expect(HarnessViewSchema.safeParse(view).success).toBe(true);
  });

  test('the view accepts a version of 64 characters and refuses 65, so the daemon must cut it (install-readings.test.ts)', () => {
    const view = (version: string) => ({
      steps: [],
      harnesses: installedHarnesses({
        ...registry({ 'claude-code': 'Claude Code' }),
        harnessInstall: () => ({ accepts: [], install: { found: true, version } }),
      }),
      complete: false,
      setUp: false,
    });
    expect(OnboardingViewSchema.safeParse(view('v'.repeat(64))).success).toBe(true);
    expect(OnboardingViewSchema.safeParse(view('v'.repeat(65))).success).toBe(false);
  });

  test('a registry that offers no install facts adds neither field', () => {
    expect(installedHarnesses(registry({ codex: 'Codex' }))).toEqual([{ key: 'codex', label: 'Codex' }]);
  });

  test('never reads an install fact in a way that waits: the registry call is synchronous and a throw there leaves the harness list intact', () => {
    const ferrets = {
      ...registry({ codex: 'Codex' }),
      harnessInstall: () => {
        throw new Error('the cache is gone');
      },
    };
    expect(installedHarnesses(ferrets)).toEqual([]);
  });

  test('are none when Ferrets is off or its registry cannot answer', () => {
    expect(installedHarnesses(undefined)).toEqual([]);
    expect(installedHarnesses(registry({ codex: 'Codex' }, true))).toEqual([]);
  });
});

describe('a tool that signs in through its own CLI', () => {
  test("carries `signIn: 'machine'` from its runtime descriptor, and a tool without one carries nothing", () => {
    const ferrets = {
      ...registry({ antigravity: 'Antigravity', codex: 'Codex' }),
      harnessRuntime: (key: string) => (key === 'antigravity' ? { signIn: 'machine' } : {}),
    } as unknown as Pick<FerretsApi, 'harnesses' | 'harnessFacts' | 'harnessInstall' | 'harnessRuntime'>;
    expect(installedHarnesses(ferrets)).toEqual([
      { key: 'antigravity', label: 'Antigravity', signIn: 'machine' },
      { key: 'codex', label: 'Codex' },
    ]);
    expect(HarnessViewSchema.safeParse({ key: 'antigravity', label: 'Antigravity', signIn: 'machine' }).success).toBe(
      true,
    );
    expect(HarnessViewSchema.safeParse({ key: 'x', label: 'X', signIn: 'other' }).success).toBe(false);
  });
});

describe('the built-in agent on the harness list', () => {
  const builtIns = () =>
    installedHarnesses(
      registry({ 'ferretry-free': 'Ferretry (free)', 'ferretry-strict': 'Ferretry (strict)', codex: 'Codex' }),
    );

  test('says which mode each key runs, and no other tool says one', () => {
    expect(builtIns().map(view => view.builtin?.mode)).toEqual(['free', 'strict', undefined]);
  });

  test("carries the contract's own strong-model list as patterns the page can test, never a list of its own", () => {
    const patterns = builtIns()[0]?.builtin?.strongModels ?? [];
    expect(patterns.length).toBe(STRONG_MODELS.length);
    const strong = (model: string) => patterns.some(pattern => new RegExp(pattern.source, pattern.flags).test(model));
    for (const model of ['claude-opus-4-5', 'gpt-5.1', 'glm-5', 'deepseek-v4-pro', 'kimi-k3'])
      expect([model, strong(model), isStrongModel(model)]).toEqual([model, true, true]);
    for (const model of ['claude-haiku-4-5', 'gpt-4o', 'llama-3'])
      expect([model, strong(model), isStrongModel(model)]).toEqual([model, false, false]);
  });
});

describe('a tool whose own plugin signs in from the app', () => {
  test('carries `ownSignIn` from its runtime descriptor, beside the machine sign-in it may spend now', () => {
    const ferrets = {
      ...registry({ kiro: 'Kiro' }),
      harnessRuntime: () => ({ ownSignIn: true, signIn: 'machine' }),
    } as unknown as Pick<FerretsApi, 'harnesses' | 'harnessFacts' | 'harnessInstall' | 'harnessRuntime'>;
    const [view] = installedHarnesses(ferrets);
    expect(view).toEqual({ key: 'kiro', label: 'Kiro', signIn: 'machine', ownSignIn: true });
    expect(HarnessViewSchema.safeParse(view).success).toBe(true);
  });
});
