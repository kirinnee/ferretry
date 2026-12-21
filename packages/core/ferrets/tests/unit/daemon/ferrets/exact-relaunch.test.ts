import { expect, test } from 'bun:test';
import { PERSON_ORIGIN } from '../../../../contract/index.ts';
import { additivesFixture } from './additives-fixture.ts';
import { relaunchRequirements } from '../../../../daemon/lib/ferrets/relaunch-requirements.ts';

const settings = { model: 'model-x', effort: 'high', fast: false };

function world() {
  const live: { model: string; effort?: string; fast?: boolean } = { ...settings };
  const f = additivesFixture({
    state: 'idle',
    session: {
      prepare: async () => {},
      stamp: async () => {},
      carry: async () => {},
      launchFacts: async () => ({ model: live.model, ...(live.effort === undefined ? {} : { effort: live.effort }) }),
      launchFast: async () => live.fast,
    },
  });
  f.registry.putDetails(f.id, { options: { ...settings } });
  let commits = 0;
  const resume = async (require = { exactSettings: true as const, stillAllowed: async () => true }) =>
    await f.service.resume(f.id, undefined, {
      origin: PERSON_ORIGIN,
      replaceLiveTerminal: true,
      require,
      committed: async () => {
        commits += 1;
      },
    });
  return { ...f, live, resume, commits: () => commits };
}

for (const change of ['model', 'effort', 'fast'] as const) {
  test(`an exact relaunch refuses a changed live ${change} before commit or launch`, async () => {
    const w = world();
    if (change === 'fast') {
      w.live.fast = true;
      w.ports.decide = async input =>
        input.fast === true ? { allow: false, code: 'fast_unverified', reason: 'unverified' } : { allow: true };
    } else w.live[change] = 'changed';
    const before = w.registry.get(w.id);
    expect((await w.resume()).ok).toBe(false);
    expect(w.commits()).toBe(0);
    expect(w.runner.starts).toBe(0);
    expect(w.registry.get(w.id)).toEqual(before);
  });
}

test('an exact relaunch refuses defaults and unknown live settings', async () => {
  for (const missing of ['model', 'effort', 'fast'] as const) {
    const w = world();
    if (missing === 'fast') delete w.live.fast;
    else w.registry.putDetails(w.id, { options: { ...settings, [missing]: undefined } });
    expect((await w.resume()).ok).toBe(false);
    expect(w.commits()).toBe(0);
    expect(w.runner.starts).toBe(0);
  }
});

test('an exact relaunch refuses a late hold after admission', async () => {
  const w = world();
  let held = false;
  w.ports.decide = async () => {
    held = true;
    return { allow: true };
  };
  expect((await w.resume({ exactSettings: true, stillAllowed: async () => !held })).ok).toBe(false);
  expect(w.commits()).toBe(0);
  expect(w.runner.starts).toBe(0);
});

test('an exact relaunch permits proved identical settings', async () => {
  const w = world();
  expect((await w.resume()).ok).toBe(true);
  expect(w.commits()).toBe(1);
  expect(w.harness.launched.at(-1)).toMatchObject({
    model: settings.model,
    effort: settings.effort,
    options: settings,
  });
});

test('an exact relaunch rereads the registry synchronously after the final awaited caller check', async () => {
  const w = world();
  const before = w.registry.get(w.id)!;
  const result = await w.resume({
    exactSettings: true,
    stillAllowed: async () => {
      w.registry.put({ ...before, state: 'working' });
      return true;
    },
  });
  expect(result.ok).toBe(false);
  expect(w.commits()).toBe(0);
  expect(w.runner.starts).toBe(0);
});

test('an ordinary relaunch retains its existing fast downgrade behaviour', async () => {
  const w = world();
  w.live.fast = true;
  w.ports.decide = async input =>
    input.fast === true ? { allow: false, code: 'fast_unverified', reason: 'unverified' } : { allow: true };
  expect((await w.service.resume(w.id, undefined, { origin: PERSON_ORIGIN, replaceLiveTerminal: true })).ok).toBe(true);
  expect(w.harness.launched.at(-1)?.options?.fast).toBe(false);
});

test('exact checks fail closed on unreadable live facts or a throwing hold, and allow no callback', async () => {
  const w = world();
  const read = {
    launchFacts: async () => ({ model: settings.model, effort: settings.effort }),
    launchFast: async () => false,
  };
  expect(await relaunchRequirements({ exactSettings: true }, w.id, settings, false, read)).toBeUndefined();
  expect(await relaunchRequirements({ exactSettings: true }, w.id, settings, false, undefined)).toContain('unknown');
  expect(
    await relaunchRequirements({ exactSettings: true }, w.id, settings, false, {
      launchFacts: async () => {
        throw new Error('unreadable');
      },
      launchFast: async () => {
        throw new Error('unreadable');
      },
    }),
  ).toContain('unknown');
  expect(
    await w.resume({
      exactSettings: true,
      stillAllowed: async () => {
        throw new Error('unreadable');
      },
    }),
  ).toMatchObject({ ok: false });
});
