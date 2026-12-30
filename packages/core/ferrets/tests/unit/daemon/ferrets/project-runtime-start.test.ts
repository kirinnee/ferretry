import { describe, expect, test } from 'bun:test';
import { ok } from '@ferretry/std';
import {
  PERSON_ORIGIN,
  type ProjectRuntime,
  type RuntimeStartResolution,
  type StartRequest,
} from '../../../../contract/index.ts';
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
 * A start that names no runtime, login or harness follows the PROJECT holding its folder (its linked runtime), ahead of the
 * machine's default. A runtime named in the command wins; a project's runtime that cannot serve refuses by name and never falls
 * to another one. Made-up names only.
 */
const PROJECT = 'Fern Garden';
const IN_PROJECT = '/work/fern-garden/packages/a';
const ELSEWHERE = '/work/elsewhere';

/** The runtimes of this machine: `garden-rt` (the project's), `home-rt` (the machine's default), `full-rt` (over its budget), `out-rt` (signed out). */
const runtimes = async (runtime: string): Promise<RuntimeStartResolution> => {
  if (runtime === 'garden-rt') return { ok: true, harness: 'claude-code', login: 'garden-login' };
  if (runtime === 'home-rt') return { ok: true, harness: 'claude-code', login: 'home-login' };
  if (runtime === 'full-rt') return { ok: true, harness: 'claude-code', login: 'full-login' };
  if (runtime === 'out-rt') return { ok: false, sentence: 'runtime out-rt needs signing in again' };
  return { ok: false, sentence: `no runtime ${runtime} exists on this machine` };
};

function fixture(
  linked: (folder: string) => Promise<ProjectRuntime | undefined> = async folder =>
    folder.startsWith('/work/fern-garden') ? { project: PROJECT, runtime: 'garden-rt' } : undefined,
) {
  let next = 0;
  const registry = new FerretRegistry([]);
  const asked: string[] = [];
  const decided: { runtime?: string; login?: string }[] = [];
  const ports = {
    now: () => T0,
    newId: () => ferretId(`ferret${++next}`),
    newName: () => `fern${next}`,
    save: async () => {},
    saveTokens: async () => {},
    harness: () => new FakeHarness('claude-code'),
    harnessKeys: () => ['claude-code'],
    runner: () => new FakeRunner(),
    decide: async (input: Parameters<FerretsPorts['decide']>[0]) => {
      decided.push({
        ...(input.runtime === undefined ? {} : { runtime: input.runtime }),
        ...(input.login === undefined ? {} : { login: input.login }),
      });
      return input.login === 'full-login'
        ? { allow: false, reason: 'login "full-login" is paused: over its daily budget on this machine' }
        : { allow: true };
    },
    runtimeStart: async (runtime: string) => await runtimes(runtime),
    defaultRuntime: async () => 'home-rt',
    projectRuntime: async (folder: string) => {
      asked.push(folder);
      return await linked(folder);
    },
    launchParts: () => [],
    sitrepSources: () => [],
    instructions: () => [],
    folder: (path: string) => ok(fenced(path)),
    stateHomeHolding: async () => undefined,
    changed: () => {},
    loginEnv: async () => ok({}),
    vault: { childEnvironment: async () => ok(emptyChildEnvironment()) },
    asks: NO_ASKS,
  } as unknown as FerretsPorts;
  const service = new FerretsService(registry, new FerretTokenDirectory(), ports);
  const start = async (request: Partial<StartRequest>) =>
    await service.start({ folder: IN_PROJECT, by: 'owner', ...request } as StartRequest, PERSON_ORIGIN);
  return { registry, start, asked, decided };
}

describe('a start that names nothing follows its project’s runtime', () => {
  test('in the project: the project’s runtime and its login, not the machine’s', async () => {
    const f = fixture();
    expect((await f.start({})).ok).toBe(true);
    expect(f.decided).toEqual([{ runtime: 'garden-rt', login: 'garden-login' }]);
  });

  test('the work folder decides: a start that works inside the project follows it', async () => {
    const f = fixture();
    expect((await f.start({ folder: ELSEWHERE, workFolder: IN_PROJECT })).ok).toBe(true);
    expect(f.decided[0]?.runtime).toBe('garden-rt');
  });

  test('outside any project, or in one that links nothing: the machine’s default, as before', async () => {
    const f = fixture();
    expect((await f.start({ folder: ELSEWHERE })).ok).toBe(true);
    expect(f.decided).toEqual([{ runtime: 'home-rt', login: 'home-login' }]);
  });

  test('a runtime named in the command wins, and the project is not even asked', async () => {
    const f = fixture();
    expect((await f.start({ runtime: 'home-rt' })).ok).toBe(true);
    expect(f.decided).toEqual([{ runtime: 'home-rt', login: 'home-login' }]);
    expect(f.asked).toEqual([]);
  });

  test('a login or a harness named in the command is not overridden either', async () => {
    const f = fixture();
    expect((await f.start({ login: 'home-login' })).ok).toBe(true);
    expect((await f.start({ harness: 'claude-code' })).ok).toBe(true);
    expect(f.asked).toEqual([]);
    expect(f.decided.map(one => one.runtime)).toEqual([undefined, undefined]);
  });
});

describe('a project’s runtime that cannot serve refuses by name and never falls to another', () => {
  const gone = async () => ({ project: PROJECT, runtime: 'lost-rt' });

  test('gone: the sentence names the project and the runtime, and nothing starts', async () => {
    const f = fixture(gone);
    const answer = await f.start({});
    expect(answer.ok).toBe(false);
    if (answer.ok) return;
    expect(answer.error.reason).toContain(`project ${PROJECT} uses runtime lost-rt`);
    expect(answer.error.reason).toContain('no runtime lost-rt exists');
    expect(f.decided).toEqual([]);
    expect(f.registry.list()).toEqual([]);
  });

  test('signed out: the same, with the runtime’s own words', async () => {
    const f = fixture(async () => ({ project: PROJECT, runtime: 'out-rt' }));
    const answer = await f.start({});
    expect(answer.ok).toBe(false);
    if (answer.ok) return;
    expect(answer.error.reason).toContain(`project ${PROJECT} uses runtime out-rt`);
    expect(answer.error.reason).toContain('needs signing in again');
    expect(f.registry.list()).toEqual([]);
  });

  test('full: a login over its budget refuses naming the project, the runtime and the login', async () => {
    const f = fixture(async () => ({ project: PROJECT, runtime: 'full-rt' }));
    const answer = await f.start({});
    expect(answer.ok).toBe(false);
    if (answer.ok) return;
    expect(answer.error.reason).toContain('login "full-login" is paused');
    expect(answer.error.reason).toContain(`project ${PROJECT} uses runtime full-rt`);
    expect(f.decided).toEqual([{ runtime: 'full-rt', login: 'full-login' }]);
    expect(f.registry.list()).toEqual([]);
  });

  test('a project read that fails refuses the start; it never falls to the machine’s runtime', async () => {
    const f = fixture(async () => {
      throw new Error('projects unreadable');
    });
    const answer = await f.start({});
    expect(answer.ok).toBe(false);
    if (answer.ok) return;
    expect(answer.error.reason).toContain('project’s runtime could not be looked up');
    expect(f.decided).toEqual([]);
  });
});
