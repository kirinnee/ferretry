/**
 * THE BUILT-IN AGENT'S RUNTIMES, MADE BY SIGN-IN: a key login for Ferretry (built in) makes the runtime(s) the first ferret starts on.
 * Strict by default; a login whose chosen model the harness contract calls strong makes BOTH, free named first. Nothing is made without a key login,
 * and nothing twice. The list of strong models is the daemon's (it rides the harness view); these tests build it from the contract itself.
 */
import { describe, expect, it } from 'bun:test';
import { STRONG_MODELS } from '@ferretry/plugin-ferretry-harness/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import type { HarnessView } from '../../../contract/index.ts';
import {
  ensureBuiltinRuntimes,
  isStrongChoice,
  planBuiltinRuntimes,
} from '../../../app/features/sign-in/builtin-runtimes.ts';

const strongModels = STRONG_MODELS.map(pattern => ({ source: pattern.source, flags: pattern.flags }));
const FREE: HarnessView = {
  key: 'ferretry-free',
  label: 'Ferretry (free)',
  builtin: { mode: 'free', strongModels },
};
const STRICT: HarnessView = {
  key: 'ferretry-strict',
  label: 'Ferretry (strict)',
  builtin: { mode: 'strict', strongModels },
};
const CODEX: HarnessView = { key: 'codex', label: 'Codex' };
const TOOLS = [CODEX, FREE, STRICT];

describe('which runtimes a key login for the built-in agent makes', () => {
  it('a weak model makes the strict runtime only', () => {
    const plan = planBuiltinRuntimes({ tools: TOOLS, loginId: 'key-1', model: 'claude-haiku-4-5', existing: [] });
    expect(plan.map(change => [change.harness, change.name])).toEqual([['ferretry-strict', 'ferretry-strict']]);
  });

  it('no chosen model is the safe default: strict only', () => {
    expect(
      planBuiltinRuntimes({ tools: TOOLS, loginId: 'k', model: undefined, existing: [] }).map(c => c.harness),
    ).toEqual(['ferretry-strict']);
  });

  it('a strong model makes both, free named first', () => {
    const plan = planBuiltinRuntimes({ tools: TOOLS, loginId: 'key-1', model: 'claude-opus-4-5', existing: [] });
    expect(plan.map(change => [change.harness, change.name])).toEqual([
      ['ferretry-free', 'ferretry-free'],
      ['ferretry-strict', 'ferretry-strict'],
    ]);
  });

  it('never makes a runtime the login already has, so running setup again adds nothing', () => {
    const existing = [{ harness: 'ferretry-strict', credential: 'key-1' }];
    expect(
      planBuiltinRuntimes({ tools: TOOLS, loginId: 'key-1', model: 'gpt-5.1', existing }).map(c => c.harness),
    ).toEqual(['ferretry-free']);
    expect(
      planBuiltinRuntimes({ tools: TOOLS, loginId: 'key-2', model: 'gpt-5.1', existing }).map(c => c.harness),
    ).toEqual(['ferretry-free', 'ferretry-strict']);
  });

  it('makes nothing when the machine lists no built-in agent', () => {
    expect(planBuiltinRuntimes({ tools: [CODEX], loginId: 'k', model: 'gpt-5', existing: [] })).toEqual([]);
  });

  it("asks the daemon's list: every pattern on the view, never one of its own", () => {
    expect(isStrongChoice(FREE, 'deepseek-v4-pro')).toBe(true);
    expect(isStrongChoice(FREE, 'llama-3')).toBe(false);
    expect(isStrongChoice({ ...FREE, builtin: { mode: 'free', strongModels: [] } }, 'claude-opus-4-5')).toBe(false);
    expect(isStrongChoice(CODEX, 'claude-opus-4-5')).toBe(false);
  });
});

/** A machine stand-in that answers the reads and records every write. */
function machine(options: {
  profiles?: string[];
  runtimes?: { name?: string; harness: string; credential: string }[];
  refuse?: string;
  executed?: boolean;
}) {
  const calls: { route: string; body?: unknown; params?: unknown }[] = [];
  let proposal = 0;
  const client = {
    call: async (route: string, init?: { body?: unknown; params?: unknown }) => {
      calls.push({
        route,
        ...(init?.body === undefined ? {} : { body: init.body }),
        ...(init?.params === undefined ? {} : { params: init.params }),
      });
      if (route === 'GET /v1/onboarding') return { steps: [], complete: false, setUp: false, harnesses: TOOLS };
      if (route === 'GET /v1/runtimes')
        return {
          runtimes: (options.runtimes ?? []).map(r => ({
            name: r.name ?? r.harness,
            harness: r.harness,
            credential: { id: r.credential },
          })),
        };
      if (route === 'GET /v1/runtimes/profiles') return { profiles: (options.profiles ?? []).map(name => ({ name })) };
      if (route === 'POST /v1/runtimes/proposals') {
        if (options.refuse !== undefined) throw new Error(options.refuse);
        proposal += 1;
        return { id: `p${proposal}` };
      }
      if (route === 'POST /v1/runtimes/proposals/:proposalId/apply')
        return options.executed === true
          ? { outcome: 'executed' }
          : { outcome: 'applied', apply: { outcome: 'committed' } };
      throw new Error(`unexpected ${route}`);
    },
  } as unknown as Pick<PluginClient, 'call'>;
  return { client, calls };
}
const writes = (calls: { route: string }[]) =>
  calls.filter(call => call.route.startsWith('POST /v1/runtimes/proposals'));
const changes = (calls: { route: string; body?: unknown }[]) =>
  calls
    .filter(call => call.route === 'POST /v1/runtimes/proposals')
    .map(call => (call.body as { change: Record<string, unknown> }).change);

describe('making them through the one runtimes create path', () => {
  it('a weak key makes one runtime: a staged runtime.put, then its apply, on that login and a new plain profile', async () => {
    const { client, calls } = machine({});
    const answer = await ensureBuiltinRuntimes(client, { loginId: 'key-1', model: 'gpt-4o' });
    expect(answer).toEqual({ kind: 'made', names: ['ferretry-strict'] });
    expect(changes(calls)).toEqual([
      {
        kind: 'runtime.put',
        name: 'ferretry-strict',
        credential: 'key-1',
        profile: 'plain',
        createPlainProfile: true,
        harness: 'ferretry-strict',
        create: true,
      },
    ]);
    expect(writes(calls).map(call => call.route)).toEqual([
      'POST /v1/runtimes/proposals',
      'POST /v1/runtimes/proposals/:proposalId/apply',
    ]);
  });

  it('a strong key makes free first, then strict; the second reuses the profile the first made', async () => {
    const { client, calls } = machine({});
    const answer = await ensureBuiltinRuntimes(client, { loginId: 'key-1', model: 'glm-5' });
    expect(answer).toEqual({ kind: 'made', names: ['ferretry-free', 'ferretry-strict'] });
    const staged = changes(calls);
    expect(staged.map(change => [change.name, change.createPlainProfile])).toEqual([
      ['ferretry-free', true],
      ['ferretry-strict', undefined],
    ]);
    expect(staged.every(change => change.profile === 'plain')).toBe(true);
  });

  it("a runtime the harness's own executor wrote (executed) counts as made", async () => {
    const { client } = machine({ executed: true });
    expect(await ensureBuiltinRuntimes(client, { loginId: 'key-1', model: undefined })).toEqual({
      kind: 'made',
      names: ['ferretry-strict'],
    });
  });

  it('a change that did not commit is said, not claimed', async () => {
    const { client } = machine({});
    const failing = {
      call: async (route: string, init?: unknown) =>
        route === 'POST /v1/runtimes/proposals/:proposalId/apply'
          ? { outcome: 'applied', apply: { outcome: 'rolled-back' } }
          : await client.call(route, init as never),
    } as unknown as Pick<PluginClient, 'call'>;
    expect(await ensureBuiltinRuntimes(failing, { loginId: 'key-1', model: undefined })).toEqual({
      kind: 'refused',
      sentence: 'ferretry-strict could not be made. Add it in Settings › Machines.',
    });
  });

  it('a second key login gets its own names: the first login already holds the plain ones', async () => {
    const existing = [{ name: 'ferretry-strict', harness: 'ferretry-strict', credential: 'key-1' }];
    expect(
      planBuiltinRuntimes({ tools: TOOLS, loginId: 'key-2', model: 'gpt-5.1', existing }).map(change => change.name),
    ).toEqual(['ferretry-free', 'ferretry-strict-key-2']);
  });

  it('a profile that is already there is reused, not made again', async () => {
    const { client, calls } = machine({ profiles: ['plain'] });
    await ensureBuiltinRuntimes(client, { loginId: 'key-1', model: undefined });
    expect(changes(calls)[0]?.createPlainProfile).toBeUndefined();
  });

  it('a login that already has both runtimes is left alone: nothing is written', async () => {
    const both = ['ferretry-free', 'ferretry-strict'].map(harness => ({ harness, credential: 'key-1' }));
    const { client, calls } = machine({ runtimes: both });
    expect(await ensureBuiltinRuntimes(client, { loginId: 'key-1', model: 'glm-5' })).toEqual({
      kind: 'made',
      names: [],
    });
    expect(writes(calls)).toEqual([]);
  });

  it("a refusal is the daemon's own sentence, said once, and the page does not throw", async () => {
    const { client } = machine({ refuse: 'This device has not been given permission to change this machine’s setup.' });
    expect(await ensureBuiltinRuntimes(client, { loginId: 'key-1', model: undefined })).toEqual({
      kind: 'refused',
      sentence: 'This device has not been given permission to change this machine’s setup.',
    });
  });

  it('no key login: nothing is read, nothing is made', async () => {
    const { client, calls } = machine({});
    expect(await ensureBuiltinRuntimes(client, undefined)).toEqual({ kind: 'later' });
    expect(calls).toEqual([]);
  });
});
